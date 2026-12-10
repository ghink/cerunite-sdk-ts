import {
  ErrCallbackInvalid,
  ErrCallbackMismatch,
  ErrIssuerMismatch,
  ErrStateMismatch,
  ErrTransactionInvalid,
  SdkError,
} from "../errors.js";
import { callbackFailure } from "./authorisation-error.js";
import type { Discovery, LoginCompletion, LoginOptions, Tokens } from "./contracts.js";
import type { IDTokenVerifier } from "./id-token-verifier.js";
import type { IssuerRuntime } from "./issuer.js";
import { loginRequest } from "./login-request.js";
import { verifyIssuedTokens } from "./token-recovery.js";
import type { Transaction, TransactionManager } from "./transaction-manager.js";
import { form } from "./values.js";
import { callbackFields, matchesFixedQuery } from "./origin.js";

const completing = { operation: "login.complete" };

/** 执行浏览器授权代码登录及其一次性回调功能 */
export class LoginFlow {
  /** 将登录信息与签发方、事务存储和令牌验证器绑定 */
  constructor(
    private readonly runtime: IssuerRuntime,
    private readonly transactions: TransactionManager,
    private readonly verifier: IDTokenVerifier,
  ) {}

  /** 存储登录事务并返回授权请求地址 */
  async begin(options: LoginOptions): Promise<string> {
    const request = loginRequest(options);
    const doc = await this.runtime.discover(),
      tx = await this.transactions.create("login");
    if (request.appState !== undefined) tx.appState = request.appState;
    if (request.maxAge !== undefined)
      tx.authenticatedAfter = Math.floor(this.runtime.clock() / 1000) - request.maxAge;

    const url = new URL(doc.authorization_endpoint);
    const values = {
      client_id: this.runtime.config.clientID,
      redirect_uri: this.runtime.redirectURI,
      response_type: "code",
      scope: request.scopes.join(" "),
      state: tx.state,
      nonce: tx.nonce,
      code_challenge: await this.transactions.challenge(tx.verifier),
      code_challenge_method: "S256",
      ...request.parameters,
    };
    url.search += (url.search ? "&" : "") + new URLSearchParams(values).toString();

    // 导航前先保存这次授权事务，回调时用它核对 state 并取回 PKCE 校验值
    await this.transactions.save(tx);
    return url.href;
  }

  /** 执行回调操作一次，并返回经过验证的令牌以及应用状态 */
  async complete(callbackURL: string): Promise<LoginCompletion> {
    const parameters = this.callbackParameters(callbackURL);
    const state = parameters.get("state") ?? "";
    if (!/^[A-Za-z0-9_-]{43}$/.test(state)) throw new SdkError(ErrStateMismatch, completing);

    const key = "login:" + state;
    const raw = await this.transactions.read(key);
    let tx: Transaction;
    let code: string;
    try {
      tx = this.transactions.check(raw, "login", completing.operation);
      code = this.callbackCode(parameters, tx, state);
    } catch (failure) {
      if (raw !== undefined) await this.consume(key, raw);
      throw failure;
    }

    // 在发起事务声明之前，先准备好验证器
    const doc = await this.prepareExchange();
    await this.consume(key, raw);
    const tokens = await this.exchange(code, tx, doc);
    return Object.freeze(
      tx.appState === undefined ? { tokens } : { tokens, appState: tx.appState },
    );
  }

  /** 声称与准备前检查的同一笔实时事务相关 */
  private async consume(key: string, expected: string | undefined): Promise<void> {
    const claimed = await this.transactions.consume(key);
    this.transactions.check(claimed, "login", completing.operation);
    if (claimed !== expected) throw new SdkError(ErrTransactionInvalid, completing);
  }

  /** 验证绑定的回调，并选择其代码或拒绝操作 */
  private callbackCode(parameters: URLSearchParams, tx: Transaction, state: string): string {
    if (tx.redirectURI !== this.runtime.redirectURI || tx.state !== state)
      throw new SdkError(ErrTransactionInvalid, completing);
    this.checkIssuer(parameters.get("iss"));

    const failure = callbackFailure(parameters, tx.appState);
    if (failure) throw failure;
    const code = parameters.get("code");
    if (!code || code.length > 4096)
      throw new SdkError(ErrCallbackInvalid, {
        ...completing,
        resourceID: "code",
      });
    return code;
  }

  /** 验证回调位置，并拒绝重复的参数 */
  private callbackParameters(callbackURL: string): URLSearchParams {
    const url = this.runtime.safeURL(callbackURL, completing),
      base = new URL(this.runtime.redirectURI);
    if (
      url.origin !== base.origin ||
      url.pathname !== base.pathname ||
      callbackURL.includes("#") ||
      !matchesFixedQuery(url, base)
    )
      throw new SdkError(ErrCallbackMismatch, completing);

    // 每个协议参数最多出现一次，避免同一登录回调产生两种解释
    for (const field of callbackFields)
      if (url.searchParams.getAll(field).length > 1)
        throw new SdkError(ErrCallbackInvalid, {
          ...completing,
          resourceID: field,
        });
    return url.searchParams;
  }

  /** 每当客户端或回调绑定签发方标识符时，都需要提供该标识符 */
  private checkIssuer(issuer: string | null): void {
    const metadataClient = this.runtime.config.clientID.toLowerCase().startsWith("https://");
    if ((issuer && issuer !== this.runtime.issuer) || (metadataClient && !issuer))
      throw new SdkError(ErrIssuerMismatch, completing);
  }

  /** 在代码交换之前加载签发方的元数据以及签名密钥 */
  async prepareExchange(): Promise<Discovery> {
    const doc = await this.runtime.discover();
    await this.verifier.prepare(doc);
    return doc;
  }

  /** 使用准备好的签发方元数据来兑换所声明的代码 */
  async exchange(code: string, tx: Transaction, doc: Discovery): Promise<Tokens> {
    const startedAt = this.runtime.clock();
    const data = await this.runtime.send({
      operation: "token.exchange",
      url: doc.token_endpoint,
      method: "POST",
      body: form({
        grant_type: "authorization_code",
        client_id: this.runtime.config.clientID,
        redirect_uri: tx.redirectURI,
        code,
        code_verifier: tx.verifier,
      }),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });

    // 换回令牌后使用原事务的 nonce 和认证时间要求验证这次登录
    return verifyIssuedTokens(this.runtime, this.verifier, data, {
      startedAt,
      nonce: tx.nonce,
      authenticatedAfter: tx.authenticatedAfter,
    });
  }
}

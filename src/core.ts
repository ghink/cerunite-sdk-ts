import { isRecord } from "./internal/values.js";
import {
  ErrCallbackInvalid,
  ErrCallbackMismatch,
  ErrFrontchannelNotConfigured,
  ErrFrontchannelRequestInvalid,
  ErrInputInvalid,
  ErrIssuerMismatch,
  SdkError,
} from "./errors.js";
import { callbackFailure } from "./internal/authorisation-error.js";
import { matchesFixedQuery } from "./internal/origin.js";
export { MemoryTransactions, type TransactionStore } from "./transactions.js";
export { RequestError, type RequestRejection } from "./internal/request-error.js";
export { AuthorisationError } from "./internal/authorisation-error.js";
export { TokenVerificationError } from "./token-verification.js";
export { base64url } from "./internal/values.js";
export type {
  HTTPRequest,
  HTTPResponse,
  Transport,
  RSAJWK,
  CryptoAdapter,
  IDClaims,
  Tokens,
  TransportOptions,
  MiniInteractionClient,
  MiniInteractionBranding,
  LoginPrompt,
  LoginOptions,
  LoginCompletion,
  MiniInteractionInput,
  MiniInteraction,
  ImpersonationOptions,
  ImpersonationRequest,
  ImpersonationInfo,
  ImpersonationSession,
  Config,
} from "./internal/contracts.js";
import type {
  Config,
  Discovery,
  Tokens,
  LoginOptions,
  LoginCompletion,
  ImpersonationOptions,
  ImpersonationRequest,
  ImpersonationSession,
  MiniInteractionInput,
  MiniInteraction,
} from "./internal/contracts.js";
import { IssuerRuntime } from "./internal/issuer.js";
import { TransactionManager } from "./internal/transaction-manager.js";
import { IDTokenVerifier } from "./internal/id-token-verifier.js";
import { RefreshManager } from "./internal/refresh-manager.js";
import { LoginFlow } from "./internal/login-flow.js";
import { NativeLogin } from "./internal/native-login.js";
import { ImpersonationAccess } from "./internal/impersonation-access.js";

/** 执行与签发方相关的身份验证和令牌操作 */
export class Client {
  private readonly runtime: IssuerRuntime;
  private readonly transactions: TransactionManager;
  private readonly verifier: IDTokenVerifier;
  private readonly refreshes: RefreshManager;
  private readonly login: LoginFlow;
  private readonly native: NativeLogin;
  private readonly impersonation: ImpersonationAccess;
  /** 初始化签发方及其协议职责 */
  constructor(config: Config) {
    this.runtime = new IssuerRuntime(config);
    this.transactions = new TransactionManager(this.runtime);
    this.verifier = new IDTokenVerifier(this.runtime);
    this.refreshes = new RefreshManager(this.runtime, this.transactions, this.verifier);
    this.login = new LoginFlow(this.runtime, this.transactions, this.verifier);
    this.native = new NativeLogin(this.runtime, this.transactions, this.login);
    this.impersonation = new ImpersonationAccess(this.runtime, this.transactions);
  }
  /** 检索并验证签发方元数据 */
  async discover(): Promise<Readonly<Discovery>> {
    return this.runtime.discover();
  }
  /** 使用 S256 凭证开始支持访问事务 */
  async beginImpersonation(options: ImpersonationOptions): Promise<ImpersonationRequest> {
    return this.impersonation.beginImpersonation(options);
  }
  /** 兑换支持工单并验证两个身份 */
  async completeImpersonation(state: string, subjectToken: string): Promise<ImpersonationSession> {
    return this.impersonation.completeImpersonation(state, subjectToken);
  }
  /** 丢弃一个待处理的本地支持事务 */
  async forgetImpersonation(state: string): Promise<void> {
    return this.impersonation.forgetImpersonation(state);
  }
  /** 提交本地账号关联交互 */
  async miniInteraction(
    transactionID: string,
    input: MiniInteractionInput,
  ): Promise<MiniInteraction> {
    return this.native.miniInteraction(transactionID, input);
  }
  /** 完成原生登录的兑换 */
  async pollMiniLogin(
    transactionID: string,
  ): Promise<{ status: "pending" } | { status: "complete"; tokens: Tokens }> {
    return this.native.pollMiniLogin(transactionID);
  }
  /** 取消待处理的原生登录 */
  async cancelMiniLogin(transactionID: string): Promise<void> {
    return this.native.cancelMiniLogin(transactionID);
  }
  /** 在不联系签发方的情况下，删除存储的本地事务 */
  async forgetMiniLogin(transactionID: string): Promise<void> {
    return this.native.forgetMiniLogin(transactionID);
  }
  /** 为已验证的账号旋转令牌 */
  async refresh(tokens: Tokens): Promise<Tokens> {
    return this.refreshes.refresh(tokens);
  }
  /** 以平台代码开始登录 */
  async beginMiniLogin(
    connectionID: string,
    platformCode: string,
    scopes = ["openid", "profile"],
  ): Promise<{
    transactionID: string;
    status: "pending" | "ready";
    expiresAt: number;
  }> {
    return this.native.beginMiniLogin(connectionID, platformCode, scopes);
  }
  /** 启动一个 OIDC 授权码登录，可携带可选的请求参数 */
  async beginLogin(options: LoginOptions = {}): Promise<string> {
    return this.login.begin(options);
  }
  /** 回调被调用，并返回了经过验证的令牌，同时保留了应用状态 */
  async completeLogin(callbackURL: string): Promise<LoginCompletion> {
    return this.login.complete(callbackURL);
  }
  /** 检索并验证当前账号信息 */
  async userInfo(tokens: Tokens): Promise<Readonly<Record<string, unknown>>> {
    const context = { operation: "userinfo.read" };
    if (tokens.claims.iss !== this.runtime.issuer) throw new SdkError(ErrIssuerMismatch, context);
    return this.runtime.userInfo(tokens.accessToken, tokens.claims.sub);
  }
  /** 开始当前会话的签发方注销操作 */
  async beginLogout(tokens: Tokens, postLogoutRedirectURI: string): Promise<string> {
    const context = { operation: "logout.begin" };
    const callback = this.runtime.callback(postLogoutRedirectURI, {
        ...context,
        resourceID: "postLogoutRedirectURI",
      }),
      doc = await this.runtime.discover(),
      tx = await this.transactions.create("logout", callback),
      url = new URL(doc.end_session_endpoint);

    // 确认身份令牌来自本实例，再将它和回调地址交给退出端点
    if (tokens.claims.iss !== this.runtime.issuer) throw new SdkError(ErrIssuerMismatch, context);

    url.searchParams.set("id_token_hint", tokens.idToken);
    url.searchParams.set("post_logout_redirect_uri", callback);
    url.searchParams.set("state", tx.state);
    await this.transactions.save(tx);
    return url.href;
  }
  /** 验证一次性注销回调功能 */
  async completeLogout(callbackURL: string): Promise<void> {
    const context = { operation: "logout.complete" };
    const url = this.runtime.safeURL(callbackURL, context);
    if (callbackURL.includes("#") || url.searchParams.getAll("state").length !== 1)
      throw new SdkError(ErrCallbackInvalid, {
        ...context,
        resourceID: "state",
      });

    const state = url.searchParams.get("state") ?? "",
      tx = this.transactions.check(
        await this.transactions.consume("logout:" + state),
        "logout",
        context.operation,
      ),
      base = new URL(tx.redirectURI);

    // 回调须返回到本次退出事务登记的地址，之后才能接受退出结果
    if (
      url.origin !== base.origin ||
      url.pathname !== base.pathname ||
      tx.state !== state ||
      !matchesFixedQuery(url, base)
    )
      throw new SdkError(ErrCallbackMismatch, context);

    const failure = callbackFailure(url.searchParams);
    if (failure) throw failure.withContext(context);
  }
  /** 返回签发方、客户端以及限制浏览器会话的时钟容忍度 */
  get sessionContext(): Readonly<{
    issuer: string;
    clientID: string;
    clockToleranceSeconds: number;
  }> {
    return Object.freeze({
      issuer: this.runtime.issuer,
      clientID: this.runtime.config.clientID,
      clockToleranceSeconds: this.runtime.clockTolerance,
    });
  }
  /** 验证一个无符号的注销请求是否与配置的接收地址相匹配 */
  frontchannelLogoutRequest(raw: string): Readonly<{ issuer: string; sid: string }> {
    const context = { operation: "frontchannel.receive" };
    const base = this.runtime.frontchannelURI;
    if (!base) throw new SdkError(ErrFrontchannelNotConfigured, context);
    const url = this.runtime.safeURL(raw, context);
    if (
      raw.includes("#") ||
      url.hash ||
      raw.length > 8192 ||
      url.origin !== base.origin ||
      url.pathname !== base.pathname
    )
      throw new SdkError(ErrFrontchannelRequestInvalid, context);

    // 要求每个配置的静态参数及其确切值
    if (!matchesFixedQuery(url, base)) throw new SdkError(ErrFrontchannelRequestInvalid, context);

    const sid = url.searchParams.get("sid");
    if (
      url.searchParams.getAll("iss").length !== 1 ||
      url.searchParams.getAll("sid").length !== 1 ||
      url.searchParams.get("iss") !== this.runtime.issuer ||
      !sid ||
      sid.length > 256 ||
      // eslint-disable-next-line no-control-regex -- 该协议明确排除了 ASCII 控制字符
      /[\u0000-\u0020\u007f]/.test(sid)
    )
      throw new SdkError(ErrFrontchannelRequestInvalid, context);
    return Object.freeze({ issuer: this.runtime.issuer, sid });
  }
  /** 验证此客户端是否发出了与已验证的协议结果完全一致的验证结果 */
  isVerifiedTokenSet(value: unknown): value is Tokens {
    return this.verifier.isVerifiedTokenSet(value);
  }
  /** 撤销刷新凭据，如果没有颁发访问令牌，则同时撤销访问令牌 */
  async revoke(tokens: Tokens): Promise<void> {
    const context = { operation: "token.revoke" };
    const supplied: Partial<Omit<Tokens, "claims">> & {
      claims?: Partial<Tokens["claims"]>;
    } = tokens;
    if (!isRecord(supplied)) throw new SdkError(ErrInputInvalid, context);
    const issuer = supplied.claims?.iss;
    const token = supplied.refreshToken ?? supplied.accessToken;
    if (typeof issuer !== "string" || typeof token !== "string" || !token.trim())
      throw new SdkError(ErrInputInvalid, context);
    if (issuer !== this.runtime.issuer) throw new SdkError(ErrIssuerMismatch, context);
    return this.runtime.revokeToken(token);
  }
}

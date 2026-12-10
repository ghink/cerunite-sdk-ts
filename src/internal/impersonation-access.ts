import {
  ErrImpersonationEnded,
  ErrImpersonationForgotten,
  ErrImpersonationIdentityMismatch,
  ErrImpersonationInvalid,
  ErrImpersonationResponseInvalid,
  ErrImpersonationScopeInvalid,
  ErrNetworkError,
  ErrNetworkTimeout,
  SdkError,
  errorAs,
} from "../errors.js";
import {
  bearerTokenType,
  object,
  string,
  form,
  impersonationUID,
  opaque32,
  impersonationScopes,
} from "./values.js";
import type {
  ImpersonationOptions,
  ImpersonationRequest,
  ImpersonationInfo,
  ImpersonationSession,
} from "./contracts.js";
import type { IssuerRuntime } from "./issuer.js";
import { RequestError } from "./request-error.js";
import type { Transaction, TransactionManager } from "./transaction-manager.js";

const accessTokenType = "urn:ietf:params:oauth:token-type:access_token";
const beginning = { operation: "impersonation.begin" };
const completing = { operation: "impersonation.complete" };
const reading = { operation: "impersonation.userinfo" };

/** 保存一个支持会话的私有可变状态 */
type SessionState = {
  /** 包含支持访问令牌，直到会话被遗忘 */
  access: string;
  /** 记录无法进一步传递的个人资料 */
  ending: boolean;
  /** 记录本地访问令牌已被丢弃 */
  closed: boolean;
  /** 记录签发方已确认撤销 */
  revoked: boolean;
  /** 在并发调用者之间共享一个临时的撤销机制 */
  closePending?: Promise<void> | undefined;
};

/** 识别传输层故障或明确由临时签发方导致的拒绝 */
function temporary(error: unknown): boolean {
  const rejection = errorAs(error, RequestError);
  if (rejection) return rejection.status === 429 || rejection.status === 503;
  const failure = errorAs(error, SdkError);
  return !!failure && (failure.is(ErrNetworkError) || failure.is(ErrNetworkTimeout));
}

/** 管理有界支持事务和可撤销的冒充会话 */
export class ImpersonationAccess {
  /** 将支持访问绑定到配置的签发方和事务存储 */
  constructor(
    private readonly runtime: IssuerRuntime,
    private readonly transactions: TransactionManager,
  ) {}
  /** 使用 S256 凭证开始支持访问事务 */
  async beginImpersonation(options: ImpersonationOptions): Promise<ImpersonationRequest> {
    if (
      !impersonationUID(options.subject) ||
      !impersonationUID(options.actor) ||
      options.subject === options.actor
    )
      throw new SdkError(ErrImpersonationInvalid, beginning);
    const scopes = impersonationScopes(options.scopes ?? ["openid"], beginning);

    // 将目标账号、实际操作者和请求范围一起保存，完成模拟访问时逐项核对
    const tx = await this.transactions.create("impersonation");
    tx.subject = options.subject;
    tx.actor = options.actor;
    tx.scopes = [...scopes];
    const codeChallenge = await this.transactions.challenge(tx.verifier);
    await this.transactions.save(tx);

    return Object.freeze({
      state: tx.state,
      clientID: tx.clientID,
      subject: tx.subject,
      actor: tx.actor,
      scopes: Object.freeze([...scopes]),
      codeChallenge,
      expiresAt: tx.expiresAt,
    });
  }
  /** 兑换支持工单并验证两个身份 */
  async completeImpersonation(state: string, subjectToken: string): Promise<ImpersonationSession> {
    if (!opaque32(state) || !opaque32(subjectToken))
      throw new SdkError(ErrImpersonationInvalid, completing);

    // 从本地事务记录恢复这一步所需的状态，并核对它的用途和有效期
    const tx = this.transactions.check(
      await this.transactions.consume("impersonation:" + state),
      "impersonation",
      completing.operation,
    );

    // 核对一次性事务中的 state、操作者和目标账号，再开始兑换临时访问凭据
    if (
      tx.state !== state ||
      !impersonationUID(tx.subject) ||
      !impersonationUID(tx.actor) ||
      tx.subject === tx.actor
    )
      throw new SdkError(ErrImpersonationInvalid, completing);
    const scopes = impersonationScopes(tx.scopes, completing);

    // 兑换门票并通过请求启动会话
    const doc = await this.runtime.discover();
    const started = this.runtime.clock();
    const data = await this.redeem(doc.token_endpoint, subjectToken, tx);
    const access = this.grantedAccess(data, scopes);
    const info = Object.freeze({
      subject: tx.subject,
      actor: tx.actor,
      scopes: Object.freeze([...scopes]),
      expiresAt: started + (data.expires_in as number) * 1000,
    });
    return this.supportSession(access, info, doc.userinfo_endpoint);
  }
  /** 将支持工单与存储的凭证进行交换 */
  private redeem(
    endpoint: string,
    subjectToken: string,
    tx: Transaction,
  ): Promise<Record<string, unknown>> {
    // 用本次模拟访问事务的 PKCE 校验值兑换令牌，将兑换请求与发起事务的客户端绑定
    return this.runtime.send({
      ...completing,
      url: endpoint,
      method: "POST",
      body: form({
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token_type: "urn:cerunite:token-type:impersonation_token",
        requested_token_type: accessTokenType,
        client_id: this.runtime.config.clientID,
        subject_token: subjectToken,
        code_verifier: tx.verifier,
      }),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
  }
  /** 验证交换响应并返回其访问令牌 */
  private grantedAccess(data: Record<string, unknown>, scopes: string[]): string {
    if (
      !bearerTokenType(data.token_type) ||
      data.issued_token_type !== accessTokenType ||
      !Number.isInteger(data.expires_in) ||
      (data.expires_in as number) < 1 ||
      (data.expires_in as number) > 300 ||
      Object.prototype.hasOwnProperty.call(data, "id_token") ||
      Object.prototype.hasOwnProperty.call(data, "refresh_token")
    )
      throw new SdkError(ErrImpersonationResponseInvalid, completing);

    const granted = string(data.scope, completing).split(" ");
    const returned = impersonationScopes(granted, completing);
    if (returned.length !== scopes.length || returned.some((scope) => !scopes.includes(scope)))
      throw new SdkError(ErrImpersonationScopeInvalid, completing);

    const access = string(data.access_token, completing, 65536);
    // eslint-disable-next-line no-control-regex -- 该协议明确排除了 ASCII 控制字符
    if (/[\x00-\x20\x7f]/.test(access))
      throw new SdkError(ErrImpersonationResponseInvalid, completing);
    return access;
  }
  /** 创建并验证一个可撤销的支持访问会话 */
  private async supportSession(
    access: string,
    info: ImpersonationInfo,
    userInfoEndpoint: string,
  ): Promise<ImpersonationSession> {
    const state: SessionState = {
      access,
      ending: false,
      closed: false,
      revoked: false,
    };

    const session: ImpersonationSession = Object.freeze({
      info,
      /** 检索并验证当前账号信息 */
      userInfo: () => this.profile(state, info, userInfoEndpoint),
      /** 禁止进一步使用并撤销访问令牌 */
      close: () => this.close(state),
      /** 丢弃本地访问令牌而不撤销它 */
      forget: () => {
        this.forget(state);
      },
    });

    try {
      // 返回模拟访问会话前先读取资料验证身份，验证失败时尝试撤销刚取得的令牌
      await session.userInfo();
    } catch (error) {
      await this.close(state).catch(() => undefined);
      throw error;
    }
    return session;
  }
  /** 丢弃本地访问令牌并终止会话 */
  private forget(state: SessionState): void {
    state.closed = true;
    state.ending = true;
    state.access = "";
  }
  /** 终止会话并在通话者之间共享一个撤销请求 */
  private close(state: SessionState): Promise<void> {
    if (state.closed)
      return state.revoked
        ? Promise.resolve()
        : Promise.reject(
            new SdkError(ErrImpersonationForgotten, {
              operation: "impersonation.close",
            }),
          );

    // 多次关闭共享同一个撤销请求，只有服务端确认后才清除本地凭据
    if (state.closePending) return state.closePending;
    state.ending = true;

    state.closePending = this.runtime
      .revokeToken(state.access, "impersonation.close")
      .then(() => {
        state.revoked = true;
        this.forget(state);
      })
      .finally(() => {
        state.closePending = undefined;
      });
    return state.closePending;
  }
  /** 验证会话是否仍能够提供个人资料信息 */
  private requireLive(state: SessionState, info: ImpersonationInfo): void {
    if (state.closed || state.ending || this.runtime.clock() >= info.expiresAt)
      throw new SdkError(ErrImpersonationEnded, reading);
  }
  /** 如果失败是暂时的，则检索个人资料并结束会话 */
  private async profile(
    state: SessionState,
    info: ImpersonationInfo,
    endpoint: string,
  ): Promise<Readonly<Record<string, unknown>>> {
    this.requireLive(state, info);
    try {
      const profile = await this.runtime.send({
        ...reading,
        url: endpoint,
        method: "GET",
        headers: { Authorization: "Bearer " + state.access },
      });
      const actor = object(profile.act, reading);

      // 资料中的目标账号和实际操作者都要与本次模拟访问会话一致
      if (
        profile.sub !== info.subject ||
        Object.keys(actor).length !== 1 ||
        actor.sub !== info.actor
      )
        throw new SdkError(ErrImpersonationIdentityMismatch, reading);

      this.requireLive(state, info);
      Object.freeze(actor);
      return Object.freeze(profile);
    } catch (error) {
      if (!temporary(error)) state.ending = true;
      throw error;
    }
  }
  /** 丢弃一个待处理的本地支持事务 */
  async forgetImpersonation(state: string): Promise<void> {
    const operation = "impersonation.forget";
    if (!opaque32(state)) throw new SdkError(ErrImpersonationInvalid, { operation });
    const raw = await this.transactions.consume("impersonation:" + state);
    if (raw !== undefined) this.transactions.check(raw, "impersonation", operation, true);
  }
}

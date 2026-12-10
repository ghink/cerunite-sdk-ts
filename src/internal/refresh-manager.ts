import {
  ErrRefreshAlreadyUsed,
  ErrRefreshLimit,
  ErrRefreshUnavailable,
  ErrRefreshUncertain,
  ErrSubjectMismatch,
  SdkError,
  errorAs,
  type SdkFault,
} from "../errors.js";
import { form } from "./values.js";
import type { Discovery, Tokens } from "./contracts.js";
import type { IssuerRuntime } from "./issuer.js";
import type { TransactionManager } from "./transaction-manager.js";
import type { IDTokenVerifier } from "./id-token-verifier.js";
import { RequestError } from "./request-error.js";
import { verifyIssuedTokens } from "./token-recovery.js";

const rotation = { operation: "token.refresh" };
/** 捕获一个刷新操作所需的凭据和预期主体信息 */
type RefreshBinding = {
  key: string;
  subject: string;
  credential: string;
};

/** 每个凭据共享一次轮换，并保留不确定的凭据结果 */
export class RefreshManager {
  private refreshing = new Map<string, { subject: string; result: Promise<Tokens> }>();
  private refreshed = new Map<string, { fault: SdkFault }>();
  private usedResults = new WeakMap<Tokens, SdkFault>();
  /** 将刷新轮换与签发方和令牌验证器绑定 */
  constructor(
    private readonly runtime: IssuerRuntime,
    private readonly transactions: TransactionManager,
    private readonly verifier: IDTokenVerifier,
  ) {}
  /** 将消耗或不确定的刷新结果记录到限定的本地存储中 */
  private rememberRefresh(tokens: Tokens, key: string, fault: SdkFault) {
    this.usedResults.set(tokens, fault);
    this.refreshed.delete(key);
    const outcome = { fault };
    this.refreshed.set(key, outcome);
    if (this.refreshed.size > 1000) {
      const oldest = this.refreshed.keys().next().value;
      if (oldest !== undefined) this.refreshed.delete(oldest);
    }
    return outcome;
  }
  /** 交换一个刷新凭据并记录其轮换结果 */
  private async exchangeRefresh(
    tokens: Tokens,
    binding: RefreshBinding,
    doc: Discovery,
  ): Promise<Tokens> {
    let data: Record<string, unknown>;
    const startedAt = this.runtime.clock();

    try {
      data = await this.runtime.send({
        ...rotation,
        url: doc.token_endpoint,
        method: "POST",
        body: form({
          grant_type: "refresh_token",
          client_id: this.runtime.config.clientID,
          refresh_token: binding.credential,
        }),
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
      });
    } catch (error) {
      const rejection = errorAs(error, RequestError);
      if (
        rejection?.code === "temporarily_unavailable" &&
        [400, 429, 503].includes(rejection.status)
      )
        throw error;

      // 将每两次失败记录为一次凭据，客户端不得重复使用这些凭据
      const invalid = rejection?.code === "invalid_grant" && [400, 401].includes(rejection.status);
      this.rememberRefresh(
        tokens,
        binding.key,
        invalid ? ErrRefreshAlreadyUsed : ErrRefreshUncertain,
      );
      if (invalid) throw error;
      throw new SdkError(ErrRefreshUncertain, rotation, error);
    }

    const outcome = this.rememberRefresh(tokens, binding.key, ErrRefreshAlreadyUsed);
    const retained = data.refresh_token === undefined || data.refresh_token === binding.credential;

    // 平台未轮换刷新令牌时沿用原凭据，随后按原会话的主体校验新令牌
    if (data.refresh_token === undefined) data = { ...data, refresh_token: binding.credential };
    return verifyIssuedTokens(this.runtime, this.verifier, data, {
      startedAt,
      subject: binding.subject,
      previousIdentity: {
        idToken: tokens.idToken,
        verifiedClaims: this.verifier.isVerifiedTokenSet(tokens) ? tokens.claims : undefined,
      },
      /** 在验证结果可发布后，释放保留的刷新凭据 */
      onVerified: () => {
        if (retained && this.refreshed.get(binding.key) === outcome)
          this.refreshed.delete(binding.key);
      },
    });
  }
  /** 为已验证的账号轮换令牌，同时共享正在进行的轮换过程 */
  async refresh(tokens: Tokens): Promise<Tokens> {
    const credential = tokens.refreshToken,
      subject = tokens.claims.sub;
    if (!credential || tokens.claims.iss !== this.runtime.issuer || !subject)
      throw new SdkError(ErrRefreshUnavailable, rotation);
    const key = await this.transactions.challenge(credential);

    // 在查阅记录的结果之前，先参与轮换活动
    const pending = this.refreshing.get(key);
    if (pending) {
      if (pending.subject !== subject) throw new SdkError(ErrSubjectMismatch, rotation);
      return pending.result;
    }

    const used = this.usedResults.get(tokens) ?? this.refreshed.get(key)?.fault;
    if (used) throw new SdkError(used, rotation);
    if (this.refreshing.size >= 1000) throw new SdkError(ErrRefreshLimit, rotation);

    const rotating = this.rotate(tokens, { key, subject, credential }).finally(() => {
      this.refreshing.delete(key);
    });
    this.refreshing.set(key, { subject, result: rotating });
    return rotating;
  }
  /** 在交换凭据之前，准备发现和签名密钥 */
  private async rotate(tokens: Tokens, binding: RefreshBinding): Promise<Tokens> {
    const doc = await this.runtime.discover();
    await this.verifier.prepare(doc);
    return this.exchangeRefresh(tokens, binding, doc);
  }
}

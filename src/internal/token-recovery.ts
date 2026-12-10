import {
  ErrTokenResponseInvalid,
  ErrSubjectMismatch,
  ErrTokenRecoveryBusy,
  ErrTokenRecoveryClosed,
  SdkError,
} from "../errors.js";
import { TokenVerificationError, type TokenVerificationRecovery } from "../token-verification.js";
import type { Tokens } from "./contracts.js";
import type { IDTokenVerifier, TokenBinding } from "./id-token-verifier.js";
import type { IssuerRuntime } from "./issuer.js";

/** 将验证与原始交换及其预期的身份相关联 */
export type VerificationBinding = TokenBinding & {
  /** 将其先前验证过的账号绑定到刷新响应中 */
  subject?: string;
  /** 在验证后释放保留的刷新凭据以供后续使用 */
  onVerified?: () => void;
};

/** 持有已颁发的凭据响应，直到验证或确认撤销为止 */
class IssuedTokenRecovery implements TokenVerificationRecovery {
  #data: Record<string, unknown> | undefined;
  #busy = false;
  #ending = false;
  #revoked = false;

  /** 仅将令牌响应字段复制到私有恢复存储中 */
  constructor(
    private readonly runtime: IssuerRuntime,
    private readonly verifier: IDTokenVerifier,
    private readonly binding: VerificationBinding,
    data: Record<string, unknown>,
  ) {
    this.#data = {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      id_token: data.id_token,
      token_type: data.token_type,
      expires_in: data.expires_in,
    };
  }

  /** 验证保留的凭据是否与原始凭证和截止日期一致 */
  async retry(): Promise<Tokens> {
    if (this.#busy)
      throw new SdkError(ErrTokenRecoveryBusy, {
        operation: "token.verification",
      });
    if (!this.#data || this.#ending)
      throw new SdkError(ErrTokenRecoveryClosed, {
        operation: "token.verification",
      });
    this.#busy = true;

    // 使用暂存的响应重试本地验证，无需再次向令牌端点兑换
    try {
      const result = await this.verifier.tokens(this.#data, this.binding);

      return this.#publish(result);
    } catch (cause) {
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- 在验证过程中，所有者可以丢弃凭据
      if (!this.#data)
        throw new SdkError(ErrTokenRecoveryClosed, { operation: "token.verification" }, cause);
      throw new TokenVerificationError(cause, this);
    } finally {
      this.#busy = false;
    }
  }

  /** 仅在原始恢复仍然有效时发布经过验证的凭据 */
  #publish(result: Tokens): Tokens {
    if (this.binding.subject && result.claims.sub !== this.binding.subject)
      throw new SdkError(ErrSubjectMismatch, {
        operation: "token.verification",
      });
    if (!this.#data || this.#ending)
      throw new SdkError(ErrTokenRecoveryClosed, {
        operation: "token.verification",
      });

    // 通知会话已通过验证，随后清除恢复对象保留的令牌和历史身份信息
    this.binding.onVerified?.();
    this.#discard();
    return result;
  }

  /** 清除恢复对象持有的令牌、历史身份和验证完成回调 */
  #discard(): void {
    this.#data = undefined;
    delete this.binding.previousIdentity;
    delete this.binding.onVerified;
  }

  /** 优先选用刷新令牌发起撤销，缺少有效的刷新令牌时改用访问令牌 */
  #credential(): string {
    for (const value of [this.#data?.refresh_token, this.#data?.access_token]) {
      if (typeof value === "string" && value.length > 0 && value.length <= 65536) return value;
    }
    throw new SdkError(ErrTokenResponseInvalid, { operation: "token.revoke" });
  }

  /** 开始撤销后停止接受验证结果，收到服务端确认时清除本地凭据 */
  async revoke(): Promise<void> {
    this.#ending = true;
    if (this.#busy) throw new SdkError(ErrTokenRecoveryBusy, { operation: "token.revoke" });
    if (this.#revoked) return;
    if (!this.#data) throw new SdkError(ErrTokenRecoveryClosed, { operation: "token.revoke" });
    this.#busy = true;

    try {
      // 收到撤销确认再清除保留的令牌，暂时失败时仍有凭据可用于重试撤销
      await this.runtime.revokeToken(this.#credential());
      this.#discard();
      this.#revoked = true;
    } catch (cause) {
      throw new TokenVerificationError(cause, this, {
        operation: "token.revoke",
      });
    } finally {
      this.#busy = false;
    }
  }

  /** 阻止进一步发布并丢弃本地保留的凭据 */
  forget(): void {
    this.#ending = true;
    this.#discard();
  }
}

/** 验证已发布的响应，并保留因不透明恢复错误导致的失败 */
export function verifyIssuedTokens(
  runtime: IssuerRuntime,
  verifier: IDTokenVerifier,
  data: Record<string, unknown>,
  binding: VerificationBinding,
): Promise<Tokens> {
  return new IssuedTokenRecovery(runtime, verifier, binding, data).retry();
}

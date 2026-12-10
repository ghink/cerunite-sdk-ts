import {
  ErrTokenRecoveryClosed,
  ErrTokenVerificationPending,
  SdkError,
  errorAs,
  type SdkErrorContext,
} from "./errors.js";
import type { Tokens } from "./internal/contracts.js";

/** 定义已颁发的凭据响应的私有恢复操作 */
export interface TokenVerificationRecovery {
  /** 验证无需再次交换凭据的保留响应 */
  retry(): Promise<Tokens>;
  /** 撤销最新的保留凭据，并在确认后清除它 */
  revoke(): Promise<void>;
  /** 丢弃保留的凭据，但不进行远程撤销操作 */
  forget(): void;
}

const recoveries = new WeakMap<TokenVerificationError, TokenVerificationRecovery>();

/** 保留验证失败上下文和私有凭据恢复操作 */
export class TokenVerificationError extends SdkError {
  /** 为在已加载的构建之间匹配此错误类命名 */
  static override readonly kind: string = "token_verification";
  /** 将其私有恢复状态与一次清理后的失败关联起来 */
  constructor(
    cause: unknown,
    recovery: TokenVerificationRecovery,
    context: SdkErrorContext = { operation: "token.verification" },
  ) {
    super(errorAs(cause, SdkError)?.fault ?? ErrTokenVerificationPending, context, cause);
    this.name = "TokenVerificationError";
    recoveries.set(this, recovery);
  }

  /** 创建一个封装器，共享此错误的恢复状态 */
  protected override derive(context: SdkErrorContext): TokenVerificationError {
    return new TokenVerificationError(this, this.#recovery(), context);
  }

  /** 检索由此错误及其包装层共享的恢复状态 */
  #recovery(): TokenVerificationRecovery {
    const recovery = recoveries.get(this);
    if (!recovery)
      throw new SdkError(ErrTokenRecoveryClosed, {
        operation: "token.recovery",
      });
    return recovery;
  }

  /** 验证保留的响应，无需重放已使用的凭据 */
  retry(): Promise<Tokens> {
    return this.#recovery().retry();
  }

  /** 撤销最新的保留凭据，并保留失败的清理操作以便重试 */
  revoke(): Promise<void> {
    return this.#recovery().revoke();
  }

  /** 在无需声明撤销的情况下清除本地恢复密钥 */
  forget(): void {
    this.#recovery().forget();
  }
}

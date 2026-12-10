import {
  ErrAccountSelectionRequired,
  ErrAuthorisationDenied,
  ErrAuthorisationFailed,
  ErrConsentRequired,
  ErrInteractionRequired,
  ErrLoginRequired,
  SdkError,
  type SdkErrorContext,
  type SdkFault,
} from "../errors.js";

/** 描述了传递给登录回调的授权错误响应 */
export type AuthorisationFailure = {
  /** 包含签发方返回的 OAuth 错误代码 */
  code?: string | undefined;
  /** 包含签发方的人类可读说明 */
  description?: string | undefined;
  /** 返回登录开始时提供的应用状态 */
  appState?: string | undefined;
};

const faults = new Map<string, SdkFault>([
  ["access_denied", ErrAuthorisationDenied],
  ["login_required", ErrLoginRequired],
  ["interaction_required", ErrInteractionRequired],
  ["consent_required", ErrConsentRequired],
  ["account_selection_required", ErrAccountSelectionRequired],
]);
const details = new WeakMap<
  AuthorisationError,
  Pick<AuthorisationFailure, "description" | "appState">
>();

/** 保留语法上有效的受限 OAuth 错误代码 */
function errorCode(value: unknown): string | undefined {
  return typeof value === "string" && /^[A-Za-z0-9_.:-]{1,64}$/.test(value) ? value : undefined;
}

/** 限定签发方的描述并替换其控制字符 */
function errorDescription(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value
    .slice(0, 512)
    // eslint-disable-next-line no-control-regex -- 该协议明确排除了 ASCII 控制字符
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim();
  return text || undefined;
}

/** 报告签发方授权错误，附带 OAuth 代码和私人详细信息 */
export class AuthorisationError extends SdkError {
  /** 为在已加载的构建之间匹配此错误类命名 */
  static override readonly kind: string = "authorisation";
  /** 包含由签发方返回的有界 OAuth 错误代码 */
  readonly code?: string | undefined;
  /** 从 OAuth 代码中选择失败类别，并保留私密细节 */
  constructor(
    failure: AuthorisationFailure,
    context: SdkErrorContext = { operation: "login.complete" },
    cause?: unknown,
  ) {
    const code = errorCode(failure.code);
    super(faults.get(code ?? "") ?? ErrAuthorisationFailed, context, cause);
    this.name = "AuthorisationError";
    this.code = code;
    details.set(this, {
      description: errorDescription(failure.description),
      appState: failure.appState,
    });
  }
  /** 返回限定的签发方解释，用于显示或诊断 */
  get description(): string | undefined {
    return details.get(this)?.description;
  }
  /** 返回登录开始时提供的应用状态 */
  get appState(): string | undefined {
    return details.get(this)?.appState;
  }
  /** 创建一个包装器，用于保存 OAuth 代码和私密信息 */
  protected override derive(context: SdkErrorContext): AuthorisationError {
    const failure = { ...details.get(this), code: this.code };
    return new AuthorisationError(failure, context, this);
  }
  /** 序列化 OAuth 代码，不包括签发方说明或应用状态 */
  override toJSON(): Record<string, unknown> {
    return { ...super.toJSON(), code: this.code };
  }
}

/** 读取单个回调参数，无需依赖 URL 实现 */
export type CallbackParameters = {
  /** 当参数不存在时，返回其第一个值或空值 */
  get(name: string): string | null;
};

/** 读取由回调参数携带的授权错误响应 */
export function callbackFailure(
  parameters: CallbackParameters,
  appState?: string,
): AuthorisationError | undefined {
  const code = parameters.get("error");
  if (code === null) return undefined;
  return new AuthorisationError({
    code,
    description: parameters.get("error_description") ?? undefined,
    appState,
  });
}

import { SdkFault, SdkError, type SdkErrorContext } from "./errors.js";
import { parseFieldValidation, type ApiFieldValidation } from "./api-validation.js";
export type { ApiFieldValidation } from "./api-validation.js";
import { isApiErrorCode, type ApiErrorCode } from "./api-error-codes.js";
/** 标识稳定的 API 故障类别 */
export class ApiFault extends SdkFault {
  /** 创建命名的失败类别 */
  constructor(
    /** 标识不同版本中的 API 类别 */
    override readonly key: string,
    message: string,
  ) {
    super(key, message);
    this.name = "ApiFault";
  }
}

/** 创建具有稳定键和消息的不可变 API 失败类别 */
function fault(key: string, message: string): Readonly<ApiFault> {
  return Object.freeze(new ApiFault(key, message));
}

/** ErrApiInput 标识无效的客户端配置或请求参数 */
export const ErrApiInput = fault("api_input", "invalid api input");
/** ErrApiNetwork 检测到网络连接不可用 */
export const ErrApiNetwork = fault("api_network", "api connection unavailable");
/** ErrApiTimeout 标识了一个超过截止时间的请求 */
export const ErrApiTimeout = fault("api_timeout", "api request timed out");
/** ErrApiCancelled 表示由调用者取消的请求 */
export const ErrApiCancelled = fault("api_cancelled", "api request cancelled");
/** ErrApiRejected 表示服务器拒绝了某个请求 */
export const ErrApiRejected = fault("api_rejected", "api request rejected");
/** ErrApiResponse 标识了位于 API 封装契约之外的响应 */
export const ErrApiResponse = fault("api_response", "invalid api response");
/** 提供非敏感的请求上下文 */
export interface ApiErrorContext extends SdkErrorContext {
  /** 包含用于识别确切故障的受限制稳定代码 */
  errorCode?: string | undefined;
  /** 包含有界机器可读取的恢复分类 */
  errorKey?: string | undefined;
  /** 包含响应 HTTP 状态 */
  status?: number | undefined;
  /** 包含 API 信封状态 */
  code?: number | undefined;
  /** 包含受限制的公共响应消息 */
  publicMessage?: string | undefined;
  /** 提供有限制的重试延迟，单位为秒 */
  retryAfter?: number | undefined;
  /** 标识被拒绝的配置字段，但不保留提交的数值 */
  validation?: ApiFieldValidation | undefined;
}
/** 将 API 失败事件与公共元数据及私有上游错误原因相结合 */
export class ApiError extends SdkError {
  /** 为在已加载的构建之间匹配此错误类命名 */
  static override readonly kind: string = "api";
  /** 包含用于识别确切故障的受限制稳定代码 */
  readonly errorCode?: string | undefined;
  /** 包含有界机器可读取的恢复分类 */
  readonly errorKey?: string | undefined;
  /** 当没有状态可用时，包含接收到的 HTTP 状态或零 */
  readonly status: number;
  /** 包含 API 信封状态 */
  readonly code?: number | undefined;
  /** 包含受限制的公共响应消息 */
  readonly publicMessage?: string | undefined;
  /** 包含服务器提供的有限重试延迟，以秒为单位 */
  readonly retryAfter?: number | undefined;
  /** 包含用于配置拒绝的有界模式字段元数据 */
  readonly validation?: Readonly<ApiFieldValidation> | undefined;
  /** 创建一个具有稳定原因和有限响应元数据的失败 */
  constructor(
    /** 对 API 操作失败进行分类 */
    override readonly fault: ApiFault,
    context: ApiErrorContext = {},
    cause?: unknown,
  ) {
    super(fault, context, cause);
    this.name = "ApiError";
    this.status = context.status ?? 0;
    this.errorCode =
      context.errorCode && /^[a-z0-9_]{1,64}$/.test(context.errorCode)
        ? context.errorCode
        : undefined;
    this.errorKey =
      context.errorKey && /^[a-z_]{1,64}$/.test(context.errorKey) ? context.errorKey : undefined;
    this.code = context.code;

    this.retryAfter =
      typeof context.retryAfter === "number" && Number.isFinite(context.retryAfter)
        ? Math.min(86_400, Math.max(0, Math.ceil(context.retryAfter)))
        : undefined;
    this.publicMessage = context.publicMessage?.slice(0, 512);

    // 只有字段校验类响应才读取字段和范围，其他错误继续保留通用诊断
    if (
      this.errorKey === "field_validation" &&
      this.status >= 400 &&
      this.status < 500 &&
      this.code === this.status
    )
      this.validation = parseFieldValidation(context.validation);
  }
  /** 创建并返回一个 API 错误包装器，该包装器保留响应元数据 */
  protected override derive(context: ApiErrorContext): ApiError {
    return new ApiError(
      this.fault,
      {
        errorCode: this.errorCode,
        errorKey: this.errorKey,
        status: this.status,
        code: this.code,
        publicMessage: this.publicMessage,
        retryAfter: this.retryAfter,
        validation: this.validation,
        ...context,
      },
      this,
    );
  }
  /** 当此 SDK 版本已知时，返回失败代码 */
  get knownErrorCode(): ApiErrorCode | undefined {
    return isApiErrorCode(this.errorCode) ? this.errorCode : undefined;
  }
  /** 在保持 API 类不变的情况下，添加操作、资源或响应上下文 */
  override withContext(context: ApiErrorContext): this {
    return super.withContext(context);
  }
  /** 序列化公共 API 的元数据，不包括上游错误原因 */
  override toJSON(): Record<string, unknown> {
    return {
      ...super.toJSON(),
      status: this.status,
      code: this.code,
      error_code: this.errorCode,
      error_key: this.errorKey,
      public_message: this.publicMessage,
      retry_after: this.retryAfter,
      validation: this.validation,
    };
  }
}

import { ErrRateLimited, ErrRequestFailed, SdkError, type SdkErrorContext } from "../errors.js";

const codes = [
  "invalid_grant",
  "invalid_token",
  "invalid_client",
  "invalid_request",
  "invalid_scope",
  "server_error",
  "unsupported_grant_type",
  "temporarily_unavailable",
  "unauthorized_client",
  "access_denied",
  "login_required",
  "interaction_required",
];

/** 仅在 OAuth 错误代码在公共允许列表中时保留该错误代码 */
function allowedCode(value: unknown): string | undefined {
  return typeof value === "string" && codes.includes(value) ? value : undefined;
}

/** 从拒绝体中读取允许列表中的 OAuth 错误代码 */
function bodyCode(body: string): string | undefined {
  if (body.length > 1048576) return undefined;
  try {
    const data: unknown = JSON.parse(body);
    return data && typeof data === "object" && "error" in data
      ? allowedCode(data.error)
      : undefined;
  } catch {
    return undefined;
  }
}

/** 描述签发方拒绝的公开详细信息 */
export type RequestRejection = {
  /** 包含可能包含 OAuth 错误代码的响应体 */
  body?: string;
  /** 包含已读取的 OAuth 错误代码 */
  code?: string | undefined;
  /** 包含有界重试延迟，以秒为单位 */
  retryAfter?: number | undefined;
};

/** 表示经过清理的签发方请求拒绝 */
export class RequestError extends SdkError {
  /** 为在已加载的构建之间匹配此错误类命名 */
  static override readonly kind: string = "request";
  /** 包含被拒绝时允许列表中的 OAuth 错误代码 */
  readonly code?: string | undefined;
  /** 包含签发方提供的有限重试延迟时间，以秒为单位 */
  readonly retryAfter?: number | undefined;
  /** 记录拒绝的 HTTP 状态和公开详细信息 */
  constructor(
    readonly status: number,
    rejection: string | Readonly<RequestRejection>,
    context: SdkErrorContext = { operation: "issuer.request" },
    cause?: unknown,
  ) {
    super(status === 429 ? ErrRateLimited : ErrRequestFailed, context, cause);
    this.name = "RequestError";
    const details = typeof rejection === "string" ? { body: rejection } : rejection;
    this.code = allowedCode(details.code) ?? bodyCode(details.body ?? "");
    this.retryAfter =
      typeof details.retryAfter === "number" && details.retryAfter >= 0
        ? Math.min(86400, Math.ceil(details.retryAfter))
        : undefined;
  }
  /** 创建一个请求拒绝包装器，保留状态、代码和延迟信息 */
  protected override derive(context: SdkErrorContext): RequestError {
    const details = { code: this.code, retryAfter: this.retryAfter };
    return new RequestError(this.status, details, context, this);
  }
  /** 将公共签发方状态序列化，无需响应体 */
  override toJSON(): Record<string, unknown> {
    return {
      ...super.toJSON(),
      status: this.status,
      code: this.code,
      retry_after: this.retryAfter,
    };
  }
}

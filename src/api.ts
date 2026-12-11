import { trustedAddress } from "./internal/origin.js";
import { requestBodyLimit, requestTextTooLarge } from "./internal/request-body.js";
import { boundedResponseBytes, jsonResponseLimit } from "./internal/response-body.js";
import { parseRetryAfter } from "./internal/retry-after.js";
import { responseFieldValidation } from "./api-validation.js";
export * from "./errors.js";
import { ErrRequestTooLarge, ErrResponseEncodingInvalid, errorAs } from "./errors.js";
import {
  ApiError,
  type ApiErrorContext,
  ErrApiInput,
  ErrApiNetwork,
  ErrApiTimeout,
  ErrApiCancelled,
  ErrApiRejected,
  ErrApiResponse,
} from "./api-errors.js";
import { apiOperations, type ApiOperation } from "./api-operations.js";
import type { PublicConfig } from "./api-models.js";
import type { ApiResponse, OperationArguments } from "./api-contracts.js";
export * from "./api-contracts.js";
import { validatePublicConfig } from "./api-config.js";
import { validIssuedResponse } from "./internal/issued-response.js";
export * from "./api-config.js";
export * from "./api-errors.js";
export * from "./api-error-codes.js";
export * from "./api-models.js";
export * from "./api-operations.js";

const configuring = { operation: "api.configure" };
const maxTimeoutMs = 120000;
const downloadResponseLimit = 64 * 1024 * 1024;
const avatarBodyLimit = 5 * 1024 * 1024;
const templateBodyLimit = 4 * 1024 * 1024;
// 服务端可能将 HTML 中的单字节符号编码为六个 JSON 字符，另预留配置字段的空间
const templateResponseLimit = templateBodyLimit * 6 + jsonResponseLimit;
const methodToken = /^[!#$%&'*+.^_`|~A-Za-z0-9-]+$/;
const forbiddenMethod = /^(CONNECT|TRACE|TRACK)$/i;
const languageRange =
  /^(?:[A-Za-z]{1,8}(?:-[A-Za-z0-9]{1,8})*|\*)(?:[ \t]*;[ \t]*q=(?:0(?:\.[0-9]{0,3})?|1(?:\.0{0,3})?))?$/;

/** 检查一个有限制的接受语言偏好列表，包括可选的质量权重 */
function validLanguageHeader(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 1024 &&
    !/[^\x20-\x7e\t]/.test(value) &&
    value.split(",").every((range) => languageRange.test(range.trim()))
  );
}

/** 描述了已注册的操作与普通 JSON 调用的区别 */
type OperationBehaviour = {
  /** 将响应正文直接作为文件返回供下载 */
  download?: boolean;
  /** 为操作选择浏览器凭据包含方式 */
  credentials?: "include" | "omit" | undefined;
  /** 在返回解包后的响应之前进行验证 */
  validate?: (data: unknown) => unknown;
};
const behaviours: Partial<Record<ApiOperation, OperationBehaviour>> = {
  getAdminAuditExport: { download: true },
  getPublicConfig: { credentials: "omit", validate: validatePublicConfig },
};
/** 选择用于 CSRF 保护的浏览器会话 */
export type ApiAudience = "account" | "admin";
/** 配置与框架无关的浏览器 API 客户端 */
export interface ApiClientOptions {
  /** 设置可信的 API 来源 */
  baseURL: string;
  /** 提供请求传输层 */
  fetch?: typeof globalThis.fetch;
  /** 选择账号或管理员会话 */
  audience?: ApiAudience | (() => ApiAudience);
  /** 提供当前会话的 CSRF 令牌，以可见的 ASCII 形式显示 */
  csrfToken?: (audience: ApiAudience) => string | undefined;
  /** 提供语言偏好列表 */
  language?: () => string;
  /** 限制请求持续时间以毫秒为单位 */
  timeoutMs?: number;
  /** 允许回环 HTTP 开发源 */
  allowLocalHTTP?: boolean;
}
/** 配置已注册的操作的一次调用 */
export interface ApiCallOptions {
  /** 限制此调用的时间，范围从 1 毫秒到 120000 毫秒 */
  timeoutMs?: number | undefined;
  /** 覆盖此请求的接受语言偏好列表 */
  language?: string | undefined;
  /** 覆盖此请求的默认 CSRF 受众 */
  audience?: ApiAudience | undefined;
}
/** 配置一个浏览器 API 请求 */
export interface ApiRequestOptions extends ApiCallOptions {
  /** 选择 HTTP 请求方法 */
  method?: string;
  /** 提供 JSON 或二进制请求载荷 */
  body?: unknown;
  /** 在收到信号时取消请求 */
  signal?: AbortSignal | undefined;
  /** 选择浏览器凭据包含 */
  credentials?: "include" | "omit" | undefined;
}
/** 为操作的必需或可选输入添加每次调用选项 */
export type CallArguments<K extends ApiOperation> =
  OperationArguments<K> extends [input: infer Input]
    ? [input: Input & ApiCallOptions]
    : OperationArguments<K> extends [input?: infer Input]
      ? [input?: Input & ApiCallOptions]
      : never;
/** 携带客户端读取的操作输入中的成员 */
type CallInput = ApiCallOptions & {
  /** 提供操作所需的路径参数 */
  params?: Record<string, string>;
  /** 提供支持的 URL 查询过滤器 */
  query?: object;
  /** 提供请求载荷 */
  body?: unknown;
  /** 在收到信号时取消请求 */
  signal?: AbortSignal | undefined;
};

/** 填充操作的路径参数并附加其查询过滤器 */
function operationPath(
  template: string,
  input: CallInput | undefined,
  context: ApiErrorContext,
): string {
  // 路由参数按路径段转义，查询参数稍后独立编码
  const path = template.replace(/:([A-Za-z_]+)/g, (_, key: string) => {
    const value = input?.params?.[key];
    if (typeof value !== "string" || !value || value === "." || value === "..")
      throw new ApiError(ErrApiInput, context);
    try {
      return encodeURIComponent(value);
    } catch (cause) {
      throw new ApiError(ErrApiInput, context, cause);
    }
  });

  const filters: unknown = input?.query;
  if (
    filters !== undefined &&
    (filters === null || typeof filters !== "object" || Array.isArray(filters))
  )
    throw new ApiError(ErrApiInput, context);

  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters ?? {})) {
    if (value === undefined) continue;
    if (typeof value !== "string" && typeof value !== "boolean" && !Number.isFinite(value))
      throw new ApiError(ErrApiInput, context);
    query.set(key, String(value));
  }
  const search = query.toString();
  return search ? path + "?" + search : path;
}

/** 在发送会话凭据之前，验证 API 来源的有效性 */
function apiOrigin(options: ApiClientOptions): string {
  let url: URL;
  try {
    url = new URL(options.baseURL);
  } catch (cause) {
    throw new ApiError(ErrApiInput, configuring, cause);
  }

  // 基地址只标识受信任的服务来源，业务路径和查询参数由各次调用提供
  if (
    !trustedAddress(url, options.allowLocalHTTP) ||
    url.search ||
    url.hash ||
    (url.pathname !== "/" && url.pathname !== "")
  )
    throw new ApiError(ErrApiInput, configuring);
  return url.origin;
}
/** 在应用撤销路由中识别客户端标识符参数 */
function clientIDParameter(parts: string[], index: number, method: string): boolean {
  return (
    method === "DELETE" &&
    ((parts.length === 4 && parts[1] === "account" && parts[2] === "apps" && index === 3) ||
      (parts.length === 6 &&
        parts[1] === "admin" &&
        parts[2] === "users" &&
        parts[4] === "apps" &&
        index === 5))
  );
}

/** 按原始字节验证 HTTPS 元数据客户端标识符 */
function metadataClientID(value: string): boolean {
  if (value.length > 2048 || /[^\x21-\x7e]|[\\#]/.test(value)) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      !!url.hostname &&
      !url.username &&
      !url.password &&
      url.pathname !== "/"
    );
  } catch {
    return false;
  }
}

/** 使用特定于操作的客户端标识符验证相对 API 路径 */
function apiPath(path: string, method: string, context: ApiErrorContext): string {
  if (
    typeof path !== "string" ||
    !path.startsWith("/") ||
    path.startsWith("//") ||
    // eslint-disable-next-line no-control-regex -- 该协议明确排除了 ASCII 控制字符
    /[\\#\s\x00-\x1f\x7f]/.test(path)
  )
    throw new ApiError(ErrApiInput, context);
  const separator = path.indexOf("?");
  const pathname = separator < 0 ? path : path.slice(0, separator);
  if (separator >= 0) {
    const query = decodedSegment(path.slice(separator + 1));
    // eslint-disable-next-line no-control-regex -- 该协议明确排除了 ASCII 控制字符
    if (query === undefined || /[\x00-\x1f\x7f]/.test(query))
      throw new ApiError(ErrApiInput, context);
  }

  const parts = pathname.split("/");
  for (const [index, part] of parts.entries()) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(part);
    } catch (cause) {
      throw new ApiError(ErrApiInput, context, cause);
    }
    if (clientIDParameter(parts, index, method) && metadataClientID(decoded)) continue;
    if (
      decoded === "." ||
      decoded === ".." ||
      // eslint-disable-next-line no-control-regex -- 该协议明确排除了 ASCII 控制字符
      /[/\\%\s\x00-\x1f\x7f]/.test(decoded)
    )
      throw new ApiError(ErrApiInput, context);
  }
  return path;
}
/** 解码一个 URL 组件，如果其转义格式不正确，则返回空值 */
function decodedSegment(segment: string): string | undefined {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}

/** 确认 URL 解析会确保每个经过验证的路径段都位于 API 前缀之下 */
function apiTarget(origin: string, path: string, context: ApiErrorContext): string {
  const target = origin + "/api/v1" + path;
  let url: URL;
  try {
    url = new URL(target);
  } catch (cause) {
    throw new ApiError(ErrApiInput, context, cause);
  }

  const written = ("/api/v1" + (path.split("?")[0] ?? "")).split("/"),
    sent = url.pathname.split("/");

  // 比较解析前后的来源和每一级路径，确认实际发送的地址仍指向调用方指定的 API
  const unchanged =
    url.origin === origin &&
    sent.length === written.length &&
    sent.every(
      (segment, index) => decodedSegment(segment) === decodedSegment(written[index] ?? ""),
    );
  if (!unchanged) throw new ApiError(ErrApiInput, context);
  return target;
}

/** 仅为上传头像和管理邮件模板的接口扩大传输上限 */
function transferLimits(path: string, method: string) {
  const pathname = (path.split("?", 1)[0] ?? "").replace(/\/$/, "");
  const verb = method.toUpperCase();
  const avatar =
    verb === "POST" &&
    (pathname === apiOperations.postAccountAvatar.path ||
      /^\/admin\/users\/[^/]+\/avatar$/.test(pathname));
  const templates =
    ((verb === "GET" || verb === "PATCH") &&
      (pathname === apiOperations.getAdminSettings.path ||
        /^\/admin\/clients\/[^/]+$/.test(pathname))) ||
    (verb === "POST" && pathname === apiOperations.postAdminClients.path);
  return {
    binary: avatar ? avatarBodyLimit : requestBodyLimit,
    json: templates ? templateBodyLimit : requestBodyLimit,
    response: templates ? templateResponseLimit : jsonResponseLimit,
  };
}

/** 编码一个请求体，并限制其媒体类型的数量 */
function encodeRequestBody(
  value: unknown,
  binary: boolean,
  limit: number,
  context: ApiErrorContext,
): Blob | string | undefined {
  // 二进制请求按文件字节数检查上限，JSON 请求按序列化后的正文检查
  if (binary) {
    const body = value as Blob;
    if (body.size > limit) throw new ApiError(ErrRequestTooLarge, context);
    return body;
  }
  if (value === undefined) return undefined;

  let body: string | undefined;
  try {
    body = JSON.stringify(value);
  } catch (cause) {
    throw new ApiError(ErrApiInput, context, cause);
  }
  if (typeof body === "string" && requestTextTooLarge(body, limit))
    throw new ApiError(ErrRequestTooLarge, context);
  return body;
}

/** 捕获即使正文无法解码时仍然可用的响应元数据 */
function responseContext(response: Response, context: ApiErrorContext): ApiErrorContext {
  return {
    ...context,
    status: response.status,
    retryAfter: parseRetryAfter(response.headers.get("Retry-After")),
  };
}

/** 将浏览器 API 封装解码为严格的 UTF-8 JSON 格式 */
function decodeEnvelope(bytes: Uint8Array<ArrayBuffer>, received: ApiErrorContext): unknown {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (cause) {
    throw new ApiError(ErrResponseEncodingInvalid, received, cause);
  }
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new ApiError(ErrApiResponse, received, cause);
  }
}

/** 选择具有浏览器端点所需 CSRF 验证的会话 */
function defaultAudience(path: string): ApiAudience {
  const pathname = (path.split("?")[0] ?? "").replace(/\/+$/, "");
  if (pathname.startsWith("/admin/")) return "admin";
  if (!pathname.startsWith("/admin-auth/")) return "account";
  return Object.values(apiOperations).find((route) => route.path === pathname)?.audience ?? "admin";
}
/** 解决自己的目录条目或报告稳定的操作输入失败 */
function registeredOperation(operation: ApiOperation, context: ApiErrorContext) {
  if (!Object.hasOwn(apiOperations, operation)) throw new ApiError(ErrApiInput, context);
  return apiOperations[operation];
}
/** 返回注册浏览器操作所需的会话受众 */
export function apiOperationAudience(operation: ApiOperation): ApiAudience {
  return registeredOperation(operation, {
    operation: "api.audience",
    resourceID: operation,
  }).audience;
}
/** 提供浏览器身份验证、账号及管理 JSON 接口 */
export class CeruniteAPI {
  private readonly origin: string;
  private readonly transport: typeof globalThis.fetch;
  /** 初始化一个无全局会话存储的隔离客户端 */
  constructor(private readonly options: ApiClientOptions) {
    this.origin = apiOrigin(options);
    this.transport = options.fetch ?? globalThis.fetch.bind(globalThis);
  }
  /** 调用一个相关的 JSON API，并解压一个最大可达 1MiB 的响应 */
  async request<T = unknown>(path: string, options: ApiRequestOptions = {}): Promise<T> {
    return this.perform(path, options, {
      operation: "api.request",
    }) as Promise<T>;
  }
  /** 下载不超过 64 MiB 的非 JSON API 响应 */
  async download(path: string, options: ApiRequestOptions = {}): Promise<Blob> {
    const context = { operation: "api.download" };
    return this.perform(path, options, context, true) as Promise<Blob>;
  }
  /** 调用已注册的操作，并传递编码的路径参数 */
  async call<K extends ApiOperation>(
    operation: K,
    ...args: CallArguments<K>
  ): Promise<ApiResponse<K>> {
    const context = { operation: "api.call", resourceID: operation };
    const definition = registeredOperation(operation, context);
    const input = args[0] as CallInput | undefined;
    const behaviour: OperationBehaviour = behaviours[operation] ?? {};

    const options: ApiRequestOptions = {
      signal: input?.signal,
      timeoutMs: input?.timeoutMs,
      credentials: behaviour.credentials,
      language: input?.language,
      audience: input?.audience,
    };
    if (!behaviour.download) {
      options.method = definition.method;
      options.body = input?.body;
    }

    // 使用操作目录登记的方法和地址发出请求，再按该操作的响应契约检查结果
    const path = operationPath(definition.path, input, context);
    const data = await this.perform(
      path,
      options,
      context,
      behaviour.download,
      definition.audience,
    );
    return (behaviour.validate?.(data) ?? data) as ApiResponse<K>;
  }
  /** 读取经过验证的公共品牌和登录设置，无需凭据 */
  async publicConfiguration(): Promise<PublicConfig> {
    return this.call("getPublicConfig");
  }
  /** 准备请求头、正文和截止时间 */
  private requestPlan(
    options: ApiRequestOptions,
    binaryResponse: boolean,
    context: ApiErrorContext,
    suggestedAudience: ApiAudience,
    limits: ReturnType<typeof transferLimits>,
  ) {
    const configuredAudience =
      this.options.audience === undefined ? suggestedAudience : this.options.audience;
    const audience: unknown =
      options.audience !== undefined
        ? options.audience
        : typeof configuredAudience === "function"
          ? configuredAudience()
          : configuredAudience;
    if (audience !== "account" && audience !== "admin") throw new ApiError(ErrApiInput, context);

    const configuredLanguage = this.options.language;
    if (
      options.language === undefined &&
      configuredLanguage !== undefined &&
      typeof configuredLanguage !== "function"
    )
      throw new ApiError(ErrApiInput, context);
    const language = options.language === undefined ? configuredLanguage?.() : options.language;
    if (language !== undefined && language !== "" && !validLanguageHeader(language))
      throw new ApiError(ErrApiInput, context);

    const token = options.credentials === "omit" ? undefined : this.options.csrfToken?.(audience);
    if (token !== undefined && (typeof token !== "string" || /[^\x21-\x7e]/.test(token)))
      throw new ApiError(ErrApiInput, context);
    const binary = typeof Blob !== "undefined" && options.body instanceof Blob;

    // 为选定的会话和主体类型准备请求标头
    const headers: Record<string, string> = {
      "X-Cerunite-Client": "web",
      Accept: binaryResponse ? "text/csv" : "application/json",
    };
    if (language) headers["Accept-Language"] = language;
    if (token) headers["X-CSRF-Token"] = token;
    if (options.body !== undefined)
      headers["Content-Type"] = binary ? "application/octet-stream" : "application/json";

    const timeout = options.timeoutMs ?? this.options.timeoutMs ?? (binary ? 45000 : 20000);
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > maxTimeoutMs)
      throw new ApiError(ErrApiInput, context);

    const requestBody = encodeRequestBody(
      options.body,
      binary,
      binary ? limits.binary : limits.json,
      context,
    );
    return { headers, timeout, requestBody };
  }

  /** 解码下载操作或验证 JSON 响应内容 */
  private async decodeResponse(
    response: Response,
    binaryResponse: boolean,
    responseLimit: number,
    signal: AbortSignal,
    context: ApiErrorContext,
  ): Promise<unknown> {
    const download = binaryResponse && response.ok;

    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = await boundedResponseBytes(
        response,
        response.ok ? (download ? downloadResponseLimit : responseLimit) : jsonResponseLimit,
        signal,
        context,
      );
    } catch (cause) {
      if (signal.aborted && cause === signal.reason) throw cause;
      throw new ApiError(ErrApiResponse, responseContext(response, context), cause);
    }

    // 成功的下载请求直接返回二进制内容，错误响应仍走统一的 API 错误解析
    if (download)
      return new Blob([bytes], {
        type: response.headers.get("Content-Type") ?? "",
      });

    const received = responseContext(response, context);
    const envelope = decodeEnvelope(bytes, received);
    if (!envelope || typeof envelope !== "object") throw new ApiError(ErrApiResponse, received);

    // 在拒绝之前要求信封字段
    const value = envelope as {
      code?: unknown;
      error_code?: unknown;
      error_key?: unknown;
      msg?: unknown;
      data?: unknown;
    };

    if (!Number.isInteger(value.code) || !Object.hasOwn(value, "data"))
      throw new ApiError(ErrApiResponse, received);
    if (response.ok && (value.code === response.status || value.code === 200)) {
      if (!validIssuedResponse(context.resourceID, value.data))
        throw new ApiError(ErrApiResponse, { ...received, code: value.code });
      return value.data;
    }

    throw new ApiError(ErrApiRejected, {
      ...received,
      code: value.code as number,
      errorCode: typeof value.error_code === "string" ? value.error_code : undefined,
      errorKey: typeof value.error_key === "string" ? value.error_key : undefined,
      publicMessage: typeof value.msg === "string" ? value.msg : undefined,
      validation: responseFieldValidation(value.data),
    });
  }

  /** 发送一个有边界的请求，并处理传输层失败 */
  private async perform(
    path: string,
    options: ApiRequestOptions,
    context: ApiErrorContext,
    binaryResponse = false,
    suggestedAudience?: ApiAudience,
  ): Promise<unknown> {
    const method = options.method === undefined ? "GET" : options.method;
    if (
      typeof method !== "string" ||
      !methodToken.test(method) ||
      forbiddenMethod.test(method) ||
      (options.body !== undefined && /^(GET|HEAD)$/i.test(method))
    )
      throw new ApiError(ErrApiInput, context);

    // 先确定路由和目标地址，再据此选择凭据适用范围与请求体大小上限
    const validatedPath = apiPath(path, method, context);
    const target = apiTarget(this.origin, validatedPath, context);
    const limits = transferLimits(validatedPath, method);
    const { headers, timeout, requestBody } = this.requestPlan(
      options,
      binaryResponse,
      context,
      suggestedAudience ?? defaultAudience(validatedPath),
      limits,
    );

    const request: RequestInit = {
      method,
      headers,
      credentials: options.credentials ?? "include",
      redirect: "error",
      cache: "no-store",
      ...(options.signal && { signal: options.signal }),
      ...(requestBody !== undefined && { body: requestBody }),
    };
    return this.exchange(target, request, timeout, context, binaryResponse, limits.response);
  }

  /** 对传输层和解码应用一个截止日期，并保留任何接收到的响应元数据 */
  private async exchange(
    target: string,
    request: RequestInit,
    timeout: number,
    context: ApiErrorContext,
    binaryResponse: boolean,
    responseLimit: number,
  ): Promise<unknown> {
    // 将调用者的取消操作和截止日期与一个 abort 信号关联起来
    const controller = new AbortController();
    const caller = request.signal;
    if (caller?.aborted) throw new ApiError(ErrApiCancelled, context, caller.reason);
    /** 取消请求的操作，并采用调用者原来的原因 */
    const cancel = () => {
      controller.abort(caller?.reason);
    };
    caller?.addEventListener("abort", cancel, { once: true });

    const deadlineError = new DOMException("Request timed out", "TimeoutError");
    const timer = setTimeout(() => {
      if (controller.signal.aborted) return;
      controller.abort(deadlineError);
    }, timeout);

    let response: Response | undefined;
    try {
      response = await this.transport(target, {
        ...request,
        signal: controller.signal,
      });

      const result = await this.decodeResponse(
        response,
        binaryResponse,
        responseLimit,
        controller.signal,
        context,
      );
      controller.signal.throwIfAborted();
      return result;
    } catch (error) {
      const failure = errorAs(error, ApiError);
      if (failure?.is(ErrApiRejected)) throw failure;
      if (failure && !controller.signal.aborted) throw error;

      const aborted = controller.signal.reason === deadlineError ? ErrApiTimeout : ErrApiCancelled;
      throw new ApiError(
        controller.signal.aborted ? aborted : ErrApiNetwork,
        response ? responseContext(response, context) : context,
        controller.signal.aborted && !failure ? (controller.signal.reason ?? error) : error,
      );
    } finally {
      clearTimeout(timer);
      caller?.removeEventListener("abort", cancel);
    }
  }
}

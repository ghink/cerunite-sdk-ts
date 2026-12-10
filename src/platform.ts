import {
  ErrIssuerInvalid,
  ErrPlatformCodeInvalid,
  ErrRequestHeaderInvalid,
  ErrResponseInvalid,
  ErrResponseEncodingInvalid,
  ErrNetworkError,
  ErrNetworkTimeout,
  ErrPlatformLoginFailed,
  ErrPlatformLoginTimeout,
  ErrRedirectForbidden,
  ErrRequestTooLarge,
  ErrResponseTooLarge,
  ErrSecureRandomFailed,
  ErrSecureRandomTimeout,
  ErrEndpointUntrusted,
  ErrWechatRedirectControlUnavailable,
  SdkError,
  errorAs,
  type SdkFault,
} from "./errors.js";
import type { HTTPRequest, HTTPResponse, Transport, TransportOptions } from "./core.js";
import {
  cacheControlLimit,
  responseHeaders,
  transportTimeout,
} from "./internal/transport-options.js";
import { trustedAddress } from "./internal/origin.js";
import { requestTextTooLarge } from "./internal/request-body.js";
import { text } from "./internal/values.js";

const timeoutMS = 10000;
const maxResponse = 1048576;
const requesting = { operation: "native.request" };
const configuring = { operation: "native.configure" };

/** 执行一个原生回调操作，具有稳定的失败率和有限的时间限制 */
export function platformCall<T>(
  code: "platform_login" | "secure_random",
  start: (resolve: (value: T) => void, fail: () => void) => void,
): Promise<T> {
  const login = code === "platform_login";
  const failed = login ? ErrPlatformLoginFailed : ErrSecureRandomFailed;
  const timedOut = login ? ErrPlatformLoginTimeout : ErrSecureRandomTimeout;
  const context = { operation: login ? "platform.login" : "platform.random" };

  return new Promise((resolve, reject) => {
    let settled = false;

    // 平台回调和超时共用一个完成标记，先返回的一方决定本次调用的结果
    const timer = setTimeout(() => {
      finish(undefined, new SdkError(timedOut, context));
    }, timeoutMS);
    /** 一旦操作完成 */
    function finish(value?: T, error?: SdkError) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(value as T);
    }

    try {
      start(
        (value) => {
          finish(value);
        },
        () => {
          finish(undefined, new SdkError(failed, context));
        },
      );
    } catch (cause) {
      finish(undefined, new SdkError(failed, context, cause));
    }
  });
}

/** 描述了用于获取平台代码的微信登录桥接 */
export interface WechatLoginAPI {
  /** 请求新的平台登录代码 */
  login(options: {
    timeout: number;
    success: (result: { code: string }) => void;
    fail: () => void;
  }): unknown;
}
/** 描述了用于获取身份代码的支付宝桥梁 */
export interface AlipayLoginAPI {
  /** 请求新的支付宝身份代码 */
  getAuthCode(options: {
    scopes: "auth_base";
    success: (result: { authCode: string }) => void;
    fail: () => void;
  }): unknown;
}
/** 验证由原生桥接返回的平台登录代码 */
function loginCode(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 2048 || /\s/.test(value))
    throw new SdkError(ErrPlatformCodeInvalid, { operation: "platform.login" });
  return value;
}
/** 在明确登录操作后，请求一个微信登录代码 */
export async function wechatLoginCode(api: WechatLoginAPI): Promise<string> {
  const result = await platformCall<{ code: string } | undefined>("platform_login", (ok, fail) =>
    api.login({ timeout: timeoutMS, success: ok, fail }),
  );
  return loginCode(result?.code);
}
/** 请求支付宝身份代码，无需个人资料或电话权限 */
export async function alipayLoginCode(api: AlipayLoginAPI): Promise<string> {
  const result = await platformCall<{ authCode: string } | undefined>(
    "platform_login",
    (ok, fail) => api.getAuthCode({ scopes: "auth_base", success: ok, fail }),
  );
  return loginCode(result?.authCode);
}

/** 按名称包含原生响应头 */
type Headers = Record<string, unknown>;
/** 包含原生响应事件所报告的标头以及可选的状态信息 */
type HeaderResult = {
  header?: Headers;
  statusCode?: number;
};
/** 包含成功回调接收到的完整原生响应 */
type NativeResult = HeaderResult & { statusCode: number; data: ArrayBuffer };
/** 描述了用于观察标头并中止的待处理的微信请求 */
export interface WechatRequestTask {
  /** 取消待处理的原生请求 */
  abort(): void;
  /** 注册原生响应标头回调 */
  onHeadersReceived(callback: (result: HeaderResult) => void): void;
}
/** 描述了传输层所需的微信运行环境和请求桥接器 */
export interface WechatHTTPAPI {
  /** 返回平台 SDK 版本 */
  getAppBaseInfo(): { SDKVersion: string };
  /** 返回原生设备平台 */
  getDeviceInfo(): { platform: string };
  /** 发起原生 HTTP 请求 */
  request(options: {
    url: string;
    method: "GET" | "POST";
    header: Record<string, string>;
    data?: string;
    dataType: "text";
    responseType: "arraybuffer";
    redirect: "manual";
    timeout: number;
    enableCache: false;
    success: (result: NativeResult) => void;
    fail: () => void;
  }): WechatRequestTask;
}
/** 检查所需的微信运行能力 */
function supportedWechat(api: WechatHTTPAPI): void {
  let supported = false;
  try {
    const version = api.getAppBaseInfo().SDKVersion;
    const platform = api.getDeviceInfo().platform;
    const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
    const [major = 0, minor = 0, patch = 0] = (match ?? []).slice(1).map(Number);

    // 同时检查微信基础库版本、运行平台和请求接口，确认该环境支持所需的重定向控制
    supported =
      !!match &&
      ["ios", "android", "devtools"].includes(platform) &&
      (major > 3 || (major === 3 && (minor > 2 || (minor === 2 && patch >= 2)))) &&
      typeof api.request === "function";
  } catch (cause) {
    throw new SdkError(ErrWechatRedirectControlUnavailable, configuring, cause);
  }
  if (!supported) throw new SdkError(ErrWechatRedirectControlUnavailable, configuring);
}
/** 解析一个地址，并在地址格式错误时报告指定的类别 */
function parseURL(value: string, fault: SdkFault, operation: string): URL {
  try {
    return new URL(value);
  } catch (cause) {
    throw new SdkError(fault, { operation }, cause);
  }
}
/** 返回经过验证的签发方来源 */
function issuerOrigin(issuer: string, allowLocalHTTP: boolean): string {
  const context = { ...configuring, resourceID: "issuer" };
  const url = parseURL(issuer, ErrIssuerInvalid, context.operation);
  if (url.origin !== issuer || !trustedAddress(url, allowLocalHTTP))
    throw new SdkError(ErrIssuerInvalid, context);
  return url.origin;
}
/** 验证传输请求的目标、主体和标头 */
function validateRequest(request: HTTPRequest, origin: string): void {
  // 先限制请求的来源和 URL 组成，再检查发给平台的请求体和请求头
  const url = parseURL(request.url, ErrEndpointUntrusted, requesting.operation);
  if (
    url.origin !== origin ||
    url.username ||
    url.password ||
    url.hash ||
    !["GET", "POST"].includes(request.method)
  )
    throw new SdkError(ErrEndpointUntrusted, requesting);
  if (
    request.body !== undefined &&
    (typeof request.body !== "string" || requestTextTooLarge(request.body))
  )
    throw new SdkError(ErrRequestTooLarge, requesting);

  for (const [key, value] of Object.entries(request.headers)) {
    if (
      !/^[a-z0-9-]+$/i.test(key) ||
      /^(cookie|origin|referer|host)$/i.test(key) ||
      typeof value !== "string" ||
      /[\r\n]/.test(value)
    )
      throw new SdkError(ErrRequestHeaderInvalid, requesting);
  }
}
/** 拒绝重定向，并声明长度超过响应限制 */
function inspectHeaders(result: HeaderResult): void {
  if (result.statusCode !== undefined && result.statusCode >= 300 && result.statusCode < 400)
    throw new SdkError(ErrRedirectForbidden, requesting);

  for (const [key, value] of Object.entries(result.header ?? {})) {
    if (key.toLowerCase() === "location") throw new SdkError(ErrRedirectForbidden, requesting);
    if (
      key.toLowerCase() === "content-length" &&
      ((typeof value !== "string" && typeof value !== "number") ||
        !/^\d+$/.test(String(value)) ||
        Number(value) > maxResponse)
    )
      throw new SdkError(ErrResponseTooLarge, requesting);
  }
}
/** 将有限制的响应体解码为严格的 UTF-8 文本 */
function responseText(data: ArrayBuffer): string {
  if (!(data instanceof ArrayBuffer)) throw new SdkError(ErrResponseInvalid, requesting);
  if (data.byteLength > maxResponse) throw new SdkError(ErrResponseTooLarge, requesting);
  try {
    return text(new Uint8Array(data));
  } catch (cause) {
    throw new SdkError(ErrResponseEncodingInvalid, requesting, cause);
  }
}
/** 读取响应头，不考虑其名称的大小写 */
function header(headers: Headers | undefined, name: string): unknown {
  const key = Object.keys(headers ?? {}).find((candidate) => candidate.toLowerCase() === name);
  return key === undefined ? undefined : headers?.[key];
}
/** 在元数据大小限制内合并所有的缓存控制字段 */
function cacheControlHeader(headers: Headers | undefined): string | undefined {
  let combined: string | undefined;
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (name.toLowerCase() !== "cache-control") continue;
    if (typeof value !== "string" || value.length > cacheControlLimit) return "no-store";
    combined = combined === undefined ? value : combined + ", " + value;
    if (combined.length > cacheControlLimit) return "no-store";
  }
  return combined;
}
/** 验证完整的原生响应，并将其转换为传输层协议规范 */
function nativeResponse(result: NativeResult): HTTPResponse {
  inspectHeaders(result);
  if (!Number.isInteger(result.statusCode) || result.statusCode < 100 || result.statusCode > 599)
    throw new SdkError(ErrResponseInvalid, requesting);
  return {
    status: result.statusCode,
    body: responseText(result.data),
    headers: responseHeaders(
      header(result.header, "retry-after"),
      cacheControlHeader(result.header),
      header(result.header, "age"),
      header(result.header, "date"),
      header(result.header, "expires"),
    ),
  };
}
/** 保留认可的传输层类别，并私下处理其他失败情况 */
function responseError(error: unknown): SdkError {
  const allowed = [
    ErrRedirectForbidden,
    ErrResponseTooLarge,
    ErrResponseInvalid,
    ErrResponseEncodingInvalid,
  ];
  const known = errorAs(error, SdkError);
  return known && allowed.some((fault) => known.is(fault))
    ? known
    : new SdkError(ErrResponseInvalid, requesting, error);
}
/** 从响应中一次性解决原生请求、标头和失败事件 */
type Settlement = {
  /** 在请求首次尝试时如果失败或得到转换后的响应，则完成处理 */
  finish: (...outcome: [SdkError] | [undefined, HTTPResponse]) => void;
  /** 执行响应检查，并在失败时终止操作 */
  guarded: (check: () => void) => void;
};

/** 创建一次性结算，设定一个本地请求的截止日期 */
function settlement(
  resolve: (result: HTTPResponse) => void,
  reject: (error: SdkError) => void,
  abort: () => void,
  timeout: number,
): Settlement {
  let settled = false;
  /** 一次性完成请求，并在失败时终止原生任务 */
  const finish = (...[error, result]: [SdkError] | [undefined, HTTPResponse]) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    if (!error) {
      resolve(result);
      return;
    }

    try {
      abort();
    } catch {
      // 在请求处理完成后丢弃原生 abort 失败的情况
    }
    reject(error);
  };
  const timer = setTimeout(() => {
    finish(new SdkError(ErrNetworkTimeout, requesting));
  }, timeout);

  /** 除非请求已经处理完毕，否则将执行响应检查 */
  const guarded = (check: () => void) => {
    if (settled) return;
    try {
      check();
    } catch (error) {
      finish(responseError(error));
    }
  };
  return { finish, guarded };
}
/** 构建原生请求选项，拒绝重定向和缓存 */
function requestOptions(
  request: HTTPRequest,
  settle: Settlement,
  timeout: number,
): Parameters<WechatHTTPAPI["request"]>[0] {
  return {
    url: request.url,
    method: request.method,
    header: { ...request.headers },
    ...(request.body === undefined ? {} : { data: request.body }),
    dataType: "text",
    responseType: "arraybuffer",
    redirect: "manual",
    timeout,
    enableCache: false,

    /** 在稍后的微任务上转换完整的响应 */
    success: (result) =>
      void Promise.resolve().then(() => {
        settle.guarded(() => {
          settle.finish(undefined, nativeResponse(result));
        });
      }),
    /** 报告传输层失败 */
    fail: () => {
      settle.finish(new SdkError(ErrNetworkError, requesting));
    },
  };
}
/** 验证由原生请求桥在运行时提供的重定向控制 */
function hasRedirectControls(value: unknown): value is WechatRequestTask {
  return (
    typeof value === "object" &&
    value !== null &&
    "abort" in value &&
    typeof value.abort === "function" &&
    "onHeadersReceived" in value &&
    typeof value.onHeadersReceived === "function"
  );
}
/** 发送一个原生请求，并在有限制的响应或失败时一次性完成处理 */
function nativeRequest(
  api: WechatHTTPAPI,
  request: HTTPRequest,
  timeout: number,
): Promise<HTTPResponse> {
  return new Promise<HTTPResponse>((resolve, reject) => {
    let task: WechatRequestTask | undefined;
    const settle = settlement(resolve, reject, () => task?.abort(), timeout);

    // 在接收任何响应之前，需要获得任务的重定向控制
    try {
      task = api.request(requestOptions(request, settle, timeout));
      if (!hasRedirectControls(task)) {
        settle.finish(new SdkError(ErrWechatRedirectControlUnavailable, requesting));
        return;
      }
      task.onHeadersReceived((result) => {
        settle.guarded(() => {
          inspectHeaders(result);
        });
      });
    } catch (cause) {
      settle.finish(new SdkError(ErrNetworkError, requesting, cause));
    }
  });
}
/** 通过本地的微信请求接口创建一个由签发方固定的传输层连接 */
export function wechatTransport(
  api: WechatHTTPAPI,
  issuer: string,
  allowLocalHTTP = false,
  options: TransportOptions = {},
): Transport {
  const origin = issuerOrigin(issuer, allowLocalHTTP);
  const timeout = transportTimeout(options, configuring.operation);
  supportedWechat(api);
  return async (request) => {
    validateRequest(request, origin);
    supportedWechat(api);
    return nativeRequest(api, request, timeout);
  };
}

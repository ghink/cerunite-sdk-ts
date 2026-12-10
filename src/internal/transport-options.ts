import { ErrInputInvalid, SdkError } from "../errors.js";
import type { TransportOptions } from "./contracts.js";

const defaultTimeout = 10000;

/** 限制用于签发方元数据的组合缓存控制字段 */
export const cacheControlLimit = 4096;

/** 验证内置传输的请求截止时间，单位为毫秒 */
export function transportTimeout(options: TransportOptions | undefined, operation: string): number {
  const timeout = options?.timeoutMs;
  if (timeout === undefined) return defaultTimeout;
  if (!Number.isInteger(timeout) || timeout < 1000 || timeout > 120000)
    throw new SdkError(ErrInputInvalid, { operation, resourceID: "timeoutMs" });
  return timeout;
}

/** 从传输层响应中选择有界重试指导和缓存策略 */
export function responseHeaders(
  retryAfter: unknown,
  cacheControl: unknown,
  age: unknown,
  date: unknown,
  expires?: unknown,
): Record<string, string> | undefined {
  const headers: Record<string, string> = {};
  if (typeof retryAfter === "string" && retryAfter.length <= 128)
    headers["retry-after"] = retryAfter;

  // 将异常或过长的缓存指令视为禁止缓存，防止后续代码误用这次响应
  if (cacheControl != null)
    headers["cache-control"] =
      typeof cacheControl === "string" && cacheControl.length <= cacheControlLimit
        ? cacheControl
        : "no-store";
  if (age != null) headers.age = typeof age === "string" && age.length <= 128 ? age : "";
  if (typeof date === "string" && date.length <= 128) headers.date = date;
  if (expires != null)
    headers.expires = typeof expires === "string" && expires.length <= 128 ? expires : "";
  return Object.keys(headers).length ? headers : undefined;
}

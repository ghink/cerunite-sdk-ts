import { parseHTTPDate } from "./http-date.js";

/** 从响应标头中读取一个有限制的重试延迟，单位为秒 */
export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
  if (!value || value.length > 128) return undefined;
  const text = value.trim();
  const seconds = /^\d+$/.test(text) ? Number(text) : (parseHTTPDate(text, now) - now) / 1000;
  if (!Number.isFinite(seconds)) return undefined;
  return Math.min(86_400, Math.max(0, Math.ceil(seconds)));
}

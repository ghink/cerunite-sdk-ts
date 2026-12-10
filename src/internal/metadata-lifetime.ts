import { parseHTTPDate } from "./http-date.js";
import { cacheControlLimit } from "./transport-options.js";

/** 在保留带引号的扩展值的同时，分离缓存指令 */
function directives(value: string): string[] {
  const result: string[] = [];
  let start = 0,
    quoted = false;
  for (let i = 0; i < value.length; i++) {
    if (quoted && value[i] === "\\") i++;
    else if (value[i] === '"') quoted = !quoted;
    else if (!quoted && value[i] === ",") {
      result.push(value.slice(start, i));
      start = i + 1;
    }
  }
  return quoted ? ["no-store"] : [...result, value.slice(start)];
}

/** 以毫秒为单位读取签发方元数据的有限生命周期 */
function metadataLifetime(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || value.length > cacheControlLimit) return 0;
  let lifetime = fallback,
    seen = false;
  for (const directive of directives(value)) {
    const [name = "", ...parameter] = directive.trim().toLowerCase().split("=");

    // 禁止缓存、重复或格式错误的 max-age 都让当前响应失去可复用期限
    if (["no-store", "no-cache"].includes(name.trim())) return 0;
    if (name.trim() !== "max-age") continue;
    if (seen) return 0;
    seen = true;
    const match = /^(?:"(\d+)"|(\d+))$/.exec(parameter.join("=").trim());
    if (!match) return 0;
    lifetime = Math.min(3600, Number(match[1] ?? match[2])) * 1000;
  }
  return lifetime;
}

/** 根据请求时间、代理存活时间和响应日期计算元数据有效期 */
export function metadataExpiry(
  headers: Record<string, string> | undefined,
  started: number,
): number {
  const date = parseHTTPDate(headers?.date, started);
  const expires = parseHTTPDate(headers?.expires, started);
  let fallback = 900000;
  if (headers?.expires !== undefined)
    fallback = Number.isFinite(expires)
      ? Math.min(3600000, Math.max(0, expires - (Number.isFinite(date) ? date : started)))
      : 0;

  const lifetime = metadataLifetime(headers?.["cache-control"], fallback);
  if (!lifetime) return 0;
  const raw = headers?.age;
  if (
    raw !== undefined &&
    (typeof raw !== "string" || raw.length > 128 || !/^\d+$/.test(raw.trim()))
  )
    return 0;
  const age = raw === undefined ? 0 : Math.min(3600, Number(raw)) * 1000;

  // 以请求开始时间扣除已缓存的时长，并与服务端日期取较早者，避免延长元数据寿命
  const origin = started - age;
  return (Number.isFinite(date) ? Math.min(origin, date) : origin) + lifetime;
}

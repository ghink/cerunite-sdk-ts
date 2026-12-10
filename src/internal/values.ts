import {
  ErrEncodingInvalid,
  ErrImpersonationScopeInvalid,
  ErrResponseInvalid,
  ErrScopeInvalid,
  ErrResponseTooLarge,
  SdkError,
  type SdkErrorContext,
} from "../errors.js";

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** 识别不区分大小写的 OAuth 承载令牌类型 */
export function bearerTokenType(value: unknown): boolean {
  return typeof value === "string" && value.toLowerCase() === "bearer";
}
/** 使用无填充的 base64url 编码字节 */
export function base64url(bytes: Uint8Array): string {
  let result = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    result += alphabet.charAt((n >>> 18) & 63) + alphabet.charAt((n >>> 12) & 63);
    if (i + 1 < bytes.length) result += alphabet.charAt((n >>> 6) & 63);
    if (i + 2 < bytes.length) result += alphabet.charAt(n & 63);
  }
  return result;
}
/** 解码指定操作的标准无填充的 base64url 值 */
export function unbase64url(raw: string, context: SdkErrorContext): Uint8Array {
  if (!raw || raw.length > 131072 || !/^[A-Za-z0-9_-]+$/.test(raw) || raw.length % 4 === 1)
    throw new SdkError(ErrEncodingInvalid, context);

  const out: number[] = [];
  let value = 0,
    bits = 0;
  for (const ch of raw) {
    value = (value << 6) | alphabet.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 255);
    }
  }

  const bytes = new Uint8Array(out);

  // 重新编码后应与输入完全一致，只接受该字节序列的规范表示
  if (base64url(bytes) !== raw) throw new SdkError(ErrEncodingInvalid, context);
  return bytes;
}
/** 将文本编码为 UTF-8 字节 */
export function utf8(text: string): Uint8Array {
  const encoded = encodeURIComponent(text);
  const bytes: number[] = [];
  for (let i = 0; i < encoded.length; i++) {
    if (encoded[i] === "%") {
      bytes.push(parseInt(encoded.slice(i + 1, i + 3), 16));
      i += 2;
    } else bytes.push(encoded.charCodeAt(i));
  }
  return new Uint8Array(bytes);
}
/** 将 UTF-8 编码的字节解码为文本数据 */
export function text(bytes: Uint8Array): string {
  return decodeURIComponent(
    Array.from(bytes, (b) => "%" + b.toString(16).padStart(2, "0")).join(""),
  );
}
/** 在未类型化的调用者或协议输入中识别一个非空对象 */
export function isRecord(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 验证由指定操作接收到的对象值 */
export function object(value: unknown, context: SdkErrorContext): Record<string, unknown> {
  if (!isRecord(value)) throw new SdkError(ErrResponseInvalid, context);
  return value as Record<string, unknown>;
}
/** 验证由指定操作接收到的有界字符串值 */
export function string(value: unknown, context: SdkErrorContext, max = 4096): string {
  if (typeof value !== "string" || !value || value.length > max)
    throw new SdkError(ErrResponseInvalid, context);
  return value;
}
/** 解析由指定操作接收到的有界 JSON 对象 */
export function parse(raw: string, context: SdkErrorContext): Record<string, unknown> {
  if (raw.length > 1048576) throw new SdkError(ErrResponseTooLarge, context);
  try {
    return object(JSON.parse(raw), context);
  } catch (cause) {
    throw new SdkError(ErrResponseInvalid, context, cause);
  }
}
/** 编码协议表单字段 */
export function form(values: Record<string, string>): string {
  return Object.entries(values)
    .map(([key, value]) => encodeURIComponent(key) + "=" + encodeURIComponent(value))
    .join("&");
}
/** 验证指定操作所要求的身份作用域 */
export function validScopes(scopes: unknown, context: SdkErrorContext): string[] {
  const allowed = ["openid", "profile", "email", "phone", "address", "offline_access"];
  if (
    !Array.isArray(scopes) ||
    !scopes.includes("openid") ||
    scopes.length > 6 ||
    new Set(scopes).size !== scopes.length ||
    !scopes.every((s: unknown): s is string => typeof s === "string" && allowed.includes(s))
  )
    throw new SdkError(ErrScopeInvalid, context);
  return [...scopes];
}
/** 验证支持身份标识符格式 */
export function impersonationUID(value: unknown): value is string {
  return typeof value === "string" && /^[\x21-\x7e]{1,256}$/.test(value);
}
/** 验证一个 32 字节的不透明协议值 */
export function opaque32(value: unknown): value is string {
  if (typeof value !== "string" || value.length !== 43) return false;
  try {
    return unbase64url(value, { operation: "value.check" }).length === 32;
  } catch {
    return false;
  }
}
/** 验证命名操作所请求的支持访问范围 */
export function impersonationScopes(value: unknown, context: SdkErrorContext): string[] {
  if (!Array.isArray(value) || value.includes("offline_access"))
    throw new SdkError(ErrImpersonationScopeInvalid, context);
  return validScopes(value, context);
}

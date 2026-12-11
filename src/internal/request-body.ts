/** 限制普通浏览器请求和原生传输层请求的大小（以字节为单位） */
export const requestBodyLimit = 64 * 1024;

/** 检查字符串的 UTF-8 编码长度，无需分配编码副本 */
export function requestTextTooLarge(body: string, limit = requestBodyLimit): boolean {
  if (body.length > limit) return true;
  let size = body.length;

  // 字符串长度先给出字节数的下限，再逐字符补足 UTF-8 编码所需的字节
  for (const character of body) {
    const firstUnit = character.charCodeAt(0);
    if (firstUnit >= 0x800) size += 2;
    else if (firstUnit >= 0x80) size++;
    if (size > limit) return true;
  }
  return false;
}

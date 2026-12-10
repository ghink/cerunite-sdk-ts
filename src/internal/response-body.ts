import { ErrResponseTooLarge, SdkError, type SdkErrorContext } from "../errors.js";

/** 限制普通 JSON 响应的大小（以字节为单位） */
export const jsonResponseLimit = 1024 * 1024;

/** 读取具有有限缓冲区的获取体，并在取消或溢出时释放它 */
export async function boundedResponseBytes(
  response: Response,
  limit: number,
  signal: AbortSignal,
  context: SdkErrorContext,
): Promise<Uint8Array<ArrayBuffer>> {
  // 逐块读取响应，在完整内容交给解析器之前执行长度限制
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array(0);

  /** 取消读取器操作，无需等待底层资源完成处理 */
  const cancel = () => {
    void reader.cancel(signal.reason).catch(() => undefined);
  };
  signal.addEventListener("abort", cancel, { once: true });
  let bytes = new Uint8Array(0);
  let length = 0;
  try {
    if (signal.aborted) cancel();
    signal.throwIfAborted();
    while (true) {
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) return bytes.subarray(0, length);

      const needed = length + chunk.value.byteLength;
      if (needed > limit) {
        cancel();
        throw new SdkError(ErrResponseTooLarge, context);
      }
      if (needed > bytes.byteLength) {
        const larger = new Uint8Array(Math.min(limit, Math.max(needed, bytes.byteLength * 2)));
        larger.set(bytes);
        bytes = larger;
      }
      bytes.set(chunk.value, length);
      length = needed;
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

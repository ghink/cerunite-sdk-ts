export * from "./errors.js";
export { TokenVerificationError } from "./token-verification.js";
import {
  ErrCryptoError,
  ErrVerificationKeyInvalid,
  ErrSecureRandomUnavailable,
  ErrSecureRandomFailed,
  ErrSecureRandomTimeout,
  SdkError,
  errorAs,
} from "./errors.js";
import { KEYUTIL, KJUR } from "jsrsasign";
import type { CryptoAdapter, TransportOptions } from "./core.js";
import { Client, type Config } from "./core.js";
import { platformCall, wechatTransport, type WechatHTTPAPI } from "./platform.js";
export {
  wechatTransport,
  wechatLoginCode,
  alipayLoginCode,
  type WechatHTTPAPI,
  type WechatRequestTask,
  type WechatLoginAPI,
  type AlipayLoginAPI,
} from "./platform.js";

const randomising = { operation: "platform.random" };

/** 将字节编码为十六进制文本 */
function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
/** 将十六进制的 SHA-256 摘要解码为字节 */
function unhex(value: string): Uint8Array {
  if (!/^[a-f0-9]{64}$/i.test(value))
    throw new SdkError(ErrCryptoError, { operation: "crypto.digest" });
  return new Uint8Array(
    Array.from(value.matchAll(/../g), ([byte]) => byte).map((b) => parseInt(b, 16)),
  );
}
/** 为没有 WebCrypto 的运行时提供 SHA-256 和 RSA 验证 */
export function miniCryptoAdapter(
  randomBytes: (length: number) => Promise<Uint8Array>,
): CryptoAdapter {
  return {
    randomBytes,
    /** 计算 SHA-256 摘要 */
    // eslint-disable-next-line @typescript-eslint/require-await -- 承诺 API 还必须拒绝同步平台或存储故障
    async sha256(message) {
      return unhex(KJUR.crypto.Util.hashHex(hex(message), "sha256"));
    },
    /** 使用公共 RSA 密钥验证 RS256 签名 */
    // eslint-disable-next-line @typescript-eslint/require-await -- 承诺 API 还必须拒绝同步平台或存储故障
    async verifyRS256(key, message, signature) {
      if (key.kty !== "RSA" || !key.n || !key.e || key.d)
        throw new SdkError(ErrVerificationKeyInvalid, {
          operation: "crypto.verify",
        });

      const verifier = new KJUR.crypto.Signature({ alg: "SHA256withRSA" });
      verifier.init(KEYUTIL.getKey({ kty: "RSA", n: key.n, e: key.e }));
      verifier.updateHex(hex(message));
      return verifier.verify(hex(signature));
    },
  };
}
/** 描述了提供加密随机值的微信桥接器 */
export interface WechatRandomAPI {
  /** 返回原生加密随机字节 */
  getRandomValues(options: {
    length: number;
    success: (result: { randomValues: ArrayBuffer }) => void;
    fail: () => void;
  }): unknown;
}
/** 从微信桥中读取随机字节，如果微信桥不存在或无效，则失败 */
export function wechatRandomBytes(
  api: WechatRandomAPI | undefined,
): (length: number) => Promise<Uint8Array> {
  return async (length) => {
    if (
      !Number.isInteger(length) ||
      length < 1 ||
      length > 1024 ||
      typeof api?.getRandomValues !== "function"
    )
      throw new SdkError(ErrSecureRandomUnavailable, randomising);

    let result: { randomValues: ArrayBuffer } | undefined;
    try {
      result = await platformCall("secure_random", (success, fail) => {
        api.getRandomValues({ length, success, fail });
      });
    } catch (cause) {
      const failure = errorAs(cause, SdkError);
      if (failure?.is(ErrSecureRandomTimeout) || failure?.is(ErrSecureRandomFailed)) throw failure;
      throw new SdkError(ErrSecureRandomUnavailable, randomising, cause);
    }

    // 平台必须返回所请求长度的随机字节，检查通过后才复制给调用方
    if (!(result?.randomValues instanceof ArrayBuffer) || result.randomValues.byteLength !== length)
      throw new SdkError(ErrSecureRandomUnavailable, randomising);
    return new Uint8Array(result.randomValues.slice(0));
  };
}

/** 通过原生微信请求和随机桥接创建一个客户端 */
export function wechatClient(
  config: Omit<Config, "crypto" | "transport">,
  api: WechatHTTPAPI & WechatRandomAPI,
  options: TransportOptions = {},
): Client {
  const transport = wechatTransport(api, config.issuer, config.allowLocalHTTP, options);
  return new Client({
    ...config,
    crypto: miniCryptoAdapter(wechatRandomBytes(api)),
    transport,
  });
}

import type { Discovery } from "./contracts.js";
import {
  ErrAccessTokenHashMismatch,
  ErrAuthenticationAgeExceeded,
  ErrIDTokenInvalid,
  ErrIDTokenClaimsInvalid,
  ErrIDTokenExpired,
  ErrIDTokenNotYetValid,
  ErrJWKSInvalid,
  ErrTokenResponseInvalid,
  ErrJWKSRefreshLimited,
  ErrSigningKeyUnknown,
  SdkError,
  errorAs,
} from "../errors.js";
import {
  base64url,
  bearerTokenType,
  unbase64url,
  utf8,
  text,
  object,
  string,
  parse,
} from "./values.js";
import type { IDClaims, Tokens, RSAJWK } from "./contracts.js";
import type { IssuerRuntime } from "./issuer.js";

const loading = { operation: "keys.load" };
const verifying = { operation: "token.verification" };

/** 冻结所有在签名 JSON 声明中的对象和数组 */
function freezeClaims(claims: IDClaims): IDClaims {
  const pending: object[] = [claims];
  for (let current = pending.pop(); current; current = pending.pop()) {
    Object.freeze(current);
    for (const value of Object.values(current as Record<string, unknown>)) {
      if (value !== null && typeof value === "object") pending.push(value);
    }
  }
  return claims;
}

/** 包含经过验证的 RSA 密钥及其模数长度（以字节为单位） */
type SigningKey = {
  /** 提供签发方的密钥标识符和公钥 */
  jwk: RSAJWK & { kid: string };
  /** 记录预期的签名长度 */
  modulusLength: number;
};

/** 将令牌验证与原始请求时间和登录预期相结合 */
export type TokenBinding = {
  /** 记录以毫秒为单位的原始令牌请求起始时间 */
  startedAt: number;
  /** 将登录响应与其原始事务 nonce 绑定 */
  nonce?: string;
  /** 设置 Unix 系统中最早可接受的身份验证时间（以秒为单位） */
  authenticatedAfter?: number | undefined;
  /** 在刷新现有授权时携带之前已签署的身份信息 */
  previousIdentity?: { idToken: string; verifiedClaims?: IDClaims | undefined };
};

/** 存储缓存的密钥，并保留一个发现密钥地址的检索结果以供后续使用 */
type SigningKeyCache = {
  uri: string;
  cached?: { keys: SigningKey[]; expiresAt: number } | undefined;
  attempt: number;
  retryAt: number;
  loading?: Promise<SigningKey[]> | undefined;
};

/** 验证签发方的签名密钥，并记录验证后的令牌结果 */
export class IDTokenVerifier {
  private verifiedResults = new WeakSet<Tokens>();
  private keyCache?: SigningKeyCache;
  /** 将令牌验证与签发方的运行时环境绑定 */
  constructor(private readonly runtime: IssuerRuntime) {}
  /** 在凭据交换之前，确保有一组当前已验证的签名密钥 */
  async prepare(doc: Discovery): Promise<SigningKey[]> {
    return this.currentKeys(this.cacheFor(doc.jwks_uri));
  }

  /** 当发现机制更改密钥地址时，选择独立的检索和退避状态 */
  private cacheFor(uri: string): SigningKeyCache {
    if (this.keyCache?.uri !== uri) this.keyCache = { uri, attempt: -Infinity, retryAt: -Infinity };
    return this.keyCache;
  }

  /** 返回所选地址的当前密钥，或开始检索这些密钥 */
  private async currentKeys(cache: SigningKeyCache): Promise<SigningKey[]> {
    if (cache.cached && this.runtime.clock() < cache.cached.expiresAt) return cache.cached.keys;
    cache.cached = undefined;
    return this.loadKeys(cache);
  }

  /** 启动由该地址的调用者共享的限流签名密钥检索 */
  private async loadKeys(cache: SigningKeyCache): Promise<SigningKey[]> {
    if (cache.loading) return cache.loading;
    if (this.runtime.clock() < cache.retryAt) throw new SdkError(ErrJWKSRefreshLimited, loading);
    cache.attempt = this.runtime.clock();

    cache.loading = this.fetchKeys(cache)
      .catch((failure: unknown) => {
        cache.retryAt = cache.attempt + 10000;
        throw failure;
      })
      .finally(() => {
        cache.loading = undefined;
      });
    return cache.loading;
  }

  /** 检索选定的密钥集，并缓存其有效的签名密钥 */
  private async fetchKeys(cache: SigningKeyCache): Promise<SigningKey[]> {
    const data = await this.runtime.signingKeys(cache.uri);
    if (!Array.isArray(data.keys) || data.keys.length > 32)
      throw new SdkError(ErrJWKSInvalid, loading);

    const keys: SigningKey[] = [];
    for (const item of data.keys) {
      let key: SigningKey | undefined;
      try {
        key = this.signingKey(item);
      } catch (cause) {
        if (errorAs(cause, SdkError)?.is(ErrJWKSInvalid)) throw cause;
        throw new SdkError(ErrJWKSInvalid, loading, cause);
      }
      if (!key) continue;

      // 同一密钥标识只能对应一把可用公钥，否则无法确定应使用哪把密钥验证
      if (keys.some((known) => known.jwk.kid === key.jwk.kid))
        throw new SdkError(ErrJWKSInvalid, loading);
      keys.push(key);
    }
    if (!keys.length) throw new SdkError(ErrJWKSInvalid, loading);

    cache.cached =
      data.expiresAt > this.runtime.clock() ? { keys, expiresAt: data.expiresAt } : undefined;
    return keys;
  }

  /** 验证一个已发布的密钥，并跳过其他算法或使用的密钥 */
  private signingKey(item: unknown): SigningKey | undefined {
    const key = object(item, loading) as unknown as SigningKey["jwk"];
    if (
      typeof key.kty !== "string" ||
      !key.kty ||
      (key.alg !== undefined && typeof key.alg !== "string") ||
      (key.use !== undefined && typeof key.use !== "string")
    )
      throw new SdkError(ErrJWKSInvalid, loading);
    if (key.kty !== "RSA" || (key.alg && key.alg !== "RS256") || (key.use && key.use !== "sig"))
      return undefined;
    string(key.kid, loading, 128);

    // 将 RSA 模数和指数解码为字节，以实际长度和数值检查密钥
    const n = unbase64url(string(key.n, loading, 1400), loading),
      e = unbase64url(string(key.e, loading, 16), loading);

    if (
      n.length < 256 ||
      n.length > 1024 ||
      !n[0] ||
      (n.length === 256 && n[0] < 128) ||
      ((n.at(-1) ?? 0) & 1) === 0 ||
      e.length > 4 ||
      e.length === 0 ||
      "d" in key ||
      (key.key_ops !== undefined &&
        (!Array.isArray(key.key_ops) ||
          key.key_ops.some((operation) => typeof operation !== "string") ||
          !key.key_ops.includes("verify") ||
          key.key_ops.includes("sign")))
    )
      throw new SdkError(ErrJWKSInvalid, loading);
    const exponent = e.reduce((total, byte) => total * 256 + byte, 0);
    if (exponent < 3 || exponent > 2147483647 || exponent % 2 !== 1)
      throw new SdkError(ErrJWKSInvalid, loading);
    return { jwk: key, modulusLength: n.length };
  }

  /** 验证 ID 令牌签名和身份声明 */
  private async verifyIDToken(
    raw: string,
    accessToken: string,
    binding: TokenBinding,
  ): Promise<IDClaims> {
    const { header, claims, parts } = this.decodeIDToken(raw);
    await this.verifySignature(header, parts);
    this.checkClaims(claims, binding);

    if (claims.at_hash !== undefined) {
      let hash: Uint8Array;
      try {
        hash = await this.runtime.config.crypto.sha256(utf8(accessToken));
      } catch (cause) {
        throw new SdkError(ErrIDTokenInvalid, verifying, cause);
      }
      if (claims.at_hash !== base64url(hash.slice(0, 16)))
        throw new SdkError(ErrAccessTokenHashMismatch, verifying);
    }
    return freezeClaims(claims);
  }

  /** 解码受限的 ID 令牌并验证其受保护的标头 */
  private decodeIDToken(raw: string): {
    header: Record<string, unknown>;
    claims: IDClaims;
    parts: [string, string, string];
  } {
    if (raw.length > 65536) throw new SdkError(ErrIDTokenInvalid, verifying);
    const [protectedHeader, encodedClaims, signature, ...extra] = raw.split(".");
    if (!protectedHeader || !encodedClaims || !signature || extra.length)
      throw new SdkError(ErrIDTokenInvalid, verifying);

    let header: Record<string, unknown>, claims: IDClaims;
    try {
      header = parse(text(unbase64url(protectedHeader, verifying)), verifying);
      const payload = text(unbase64url(encodedClaims, verifying));
      claims = parse(payload, verifying) as IDClaims;
    } catch (cause) {
      throw new SdkError(ErrIDTokenInvalid, verifying, cause);
    }

    // 只允许本地验证器支持的签名头，公钥始终从已发现的密钥集选择
    if (
      header.alg !== "RS256" ||
      typeof header.kid !== "string" ||
      header.kid.length > 128 ||
      header.jku ||
      header.x5u ||
      header.crit ||
      header.b64 !== undefined ||
      (header.typ !== undefined && header.typ !== "JWT")
    )
      throw new SdkError(ErrIDTokenInvalid, verifying);
    return {
      header,
      claims,
      parts: [protectedHeader, encodedClaims, signature],
    };
  }

  /** 验证令牌签名是否与当前签发方密钥集一致 */
  private async verifySignature(
    header: Record<string, unknown>,
    parts: [string, string, string],
  ): Promise<void> {
    const doc = await this.runtime.discover();
    const cache = this.cacheFor(doc.jwks_uri);
    const keys = await this.currentKeys(cache);
    let key = keys.find((k) => k.jwk.kid === header.kid);

    // 找不到对应公钥时允许刷新密钥集，两次尝试之间保留间隔以容纳密钥轮换
    if (!key && this.runtime.clock() - cache.attempt >= 10000) {
      key = (await this.loadKeys(cache)).find((k) => k.jwk.kid === header.kid);
    }
    if (!key) throw new SdkError(ErrSigningKeyUnknown, verifying);

    const signature = unbase64url(parts[2], verifying);
    if (signature.length !== key.modulusLength) throw new SdkError(ErrIDTokenInvalid, verifying);
    let verified = false;
    try {
      verified = await this.runtime.config.crypto.verifyRS256(
        key.jwk,
        utf8(parts[0] + "." + parts[1]),
        signature,
      );
    } catch (cause) {
      throw new SdkError(ErrIDTokenInvalid, verifying, cause);
    }
    if (!verified) throw new SdkError(ErrIDTokenInvalid, verifying);
  }

  /** 验证签发方、受众、nonce、会话和生命周期声明 */
  private checkClaims(claims: IDClaims, binding: TokenBinding, historical = false): void {
    if (
      !this.identified(claims) ||
      !this.timed(claims) ||
      (binding.nonce !== undefined && claims.nonce !== binding.nonce) ||
      (claims.sid !== undefined &&
        (typeof claims.sid !== "string" || !claims.sid || claims.sid.length > 256))
    )
      throw new SdkError(ErrIDTokenClaimsInvalid, verifying);
    this.checkLifetime(claims, historical);
    this.checkAuthenticationAge(claims, binding.authenticatedAfter);
  }

  /** 验证声明签发方、主体和受众的绑定情况 */
  private identified(claims: IDClaims): boolean {
    // 受众必须包含当前客户端，多受众令牌还须指明当前客户端是获授权的一方
    const client = this.runtime.config.clientID,
      aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    return (
      claims.iss === this.runtime.issuer &&
      typeof claims.sub === "string" &&
      !!claims.sub &&
      claims.sub.length <= 255 &&
      aud.length > 0 &&
      aud.every(
        (entry) =>
          typeof entry === "string" &&
          (entry === client || this.runtime.config.trustedAudiences?.includes(entry)),
      ) &&
      aud.includes(client) &&
      ((aud.length === 1 && claims.azp === undefined) || claims.azp === client)
    );
  }

  /** 验证时间声明是否格式正确且顺序排列 */
  private timed(claims: IDClaims): boolean {
    return (
      Number.isFinite(claims.exp) &&
      Number.isFinite(claims.iat) &&
      claims.exp > claims.iat &&
      (claims.nbf === undefined || typeof claims.nbf === "number")
    );
  }

  /** 将令牌的寿命与协议时钟及其容忍度进行比较 */
  private checkLifetime(claims: IDClaims, historical: boolean): void {
    const now = this.runtime.clock() / 1000,
      tolerance = this.runtime.clockTolerance;
    if (!historical && claims.exp <= now - tolerance)
      throw new SdkError(ErrIDTokenExpired, verifying);
    const start = Math.max(claims.iat, (claims.nbf as number | undefined) ?? 0);
    if (start > now + tolerance) throw new SdkError(ErrIDTokenNotYetValid, verifying);
  }

  /** 需要的时间不得早于请求的最大时间 */
  private checkAuthenticationAge(claims: IDClaims, earliest?: number): void {
    if (earliest === undefined) return;
    if (
      typeof claims.auth_time !== "number" ||
      !Number.isFinite(claims.auth_time) ||
      claims.auth_time < earliest - this.runtime.clockTolerance
    )
      throw new SdkError(ErrAuthenticationAgeExceeded, verifying);
  }

  /** 验证新的 ID 令牌或恢复现有刷新授权中的签名身份 */
  private async identity(
    data: Record<string, unknown>,
    accessToken: string,
    binding: TokenBinding,
  ) {
    const previous = binding.previousIdentity;
    if (data.id_token !== undefined || !previous) {
      const idToken = string(data.id_token, verifying, 65536);
      const claims = await this.verifyIDToken(idToken, accessToken, binding);
      return { idToken, claims };
    }
    const idToken = string(previous.idToken, verifying, 65536);
    if (previous.verifiedClaims) return { idToken, claims: previous.verifiedClaims };

    // 将更新的访问凭据与从存储中恢复的已签名身份绑定
    const { header, claims, parts } = this.decodeIDToken(idToken);
    await this.verifySignature(header, parts);
    this.checkClaims(claims, binding, true);
    await this.runtime.userInfo(accessToken, claims.sub);
    return { idToken, claims: freezeClaims(claims) };
  }

  /** 验证接收到的令牌是否与原始请求截止时间一致 */
  async tokens(data: Record<string, unknown>, binding: TokenBinding): Promise<Tokens> {
    if (
      !bearerTokenType(data.token_type) ||
      typeof data.expires_in !== "number" ||
      !Number.isFinite(data.expires_in) ||
      data.expires_in <= 0 ||
      data.expires_in > 86400
    )
      throw new SdkError(ErrTokenResponseInvalid, verifying);
    const accessToken = string(data.access_token, verifying, 65536),
      refreshToken =
        data.refresh_token === undefined ? undefined : string(data.refresh_token, verifying, 65536);

    // 先验证身份令牌与访问令牌的绑定，再将这组令牌标记为已验证
    const { idToken, claims } = await this.identity(data, accessToken, binding);
    const tokens = Object.freeze({
      accessToken,
      idToken,
      ...(refreshToken === undefined ? {} : { refreshToken }),
      claims,
      expiresAt: binding.startedAt + data.expires_in * 1000,
    });
    this.verifiedResults.add(tokens);
    return tokens;
  }
  /** 验证该验证器是否发出了完全相同的不可更改结果 */
  isVerifiedTokenSet(value: unknown): value is Tokens {
    return typeof value === "object" && value !== null && this.verifiedResults.has(value as Tokens);
  }
}

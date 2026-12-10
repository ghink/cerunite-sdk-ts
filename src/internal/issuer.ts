import {
  ErrCallbackInvalid,
  ErrClientIDInvalid,
  ErrFrontchannelURIInvalid,
  ErrInputInvalid,
  ErrIssuerInvalid,
  ErrURLInvalid,
  ErrIssuerMismatch,
  ErrSubjectMismatch,
  ErrNetworkError,
  ErrURLUnsafe,
  ErrEndpointUntrusted,
  SdkError,
  errorAs,
  type SdkErrorContext,
} from "../errors.js";
import { string, parse, form } from "./values.js";
import type { Config, HTTPResponse, Discovery } from "./contracts.js";
import { callbackFields, trustedAddress, validAuthorisationQuery } from "./origin.js";
import { RequestError } from "./request-error.js";
import { parseRetryAfter } from "./retry-after.js";
import { metadataExpiry } from "./metadata-lifetime.js";

const endpoints = [
  "authorization_endpoint",
  "token_endpoint",
  "jwks_uri",
  "userinfo_endpoint",
  "revocation_endpoint",
  "end_session_endpoint",
] as const;

/** 对签发方端点的一个请求 */
export type IssuerRequest = {
  /** 记录故障的 SDK 操作名称 */
  operation: string;
  /** 查找签发方端点 */
  url: string;
  /** 选择 HTTP 请求方法 */
  method: "GET" | "POST";
  /** 提供编码的请求体 */
  body?: string;
  /** 在 JSON 接受头中添加请求头 */
  headers?: Record<string, string>;
};

/** 验证签发方的配置，并管理发现和传输过程 */
export class IssuerRuntime {
  /** 包含已验证的前通道注销接收地址 */
  readonly frontchannelURI: URL | undefined;
  /** 包含已验证的签发方来源 */
  readonly issuer: string;
  /** 包含已验证的注册登录回调 */
  readonly redirectURI: string;
  /** 读取协议时钟的毫秒数 */
  readonly clock: () => number;
  /** 包含令牌时间的接受时钟差异，以秒为单位 */
  readonly clockTolerance: number;
  private discovery: { document: Readonly<Discovery>; expires: number } | undefined;
  private discoveryLoad: Promise<Readonly<Discovery>> | undefined;
  /** 验证并冻结客户端配置 */
  constructor(readonly config: Config) {
    const audiences: unknown = config.trustedAudiences;
    if (
      audiences !== undefined &&
      (!Array.isArray(audiences) ||
        !audiences.every(
          (value: unknown): value is string => typeof value === "string" && value.trim().length > 0,
        ))
    )
      throw new SdkError(ErrInputInvalid, {
        operation: "client.configure",
        resourceID: "trustedAudiences",
      });

    // 复制并冻结客户端配置，后续发现和令牌校验使用同一组受信任的参数
    this.config = Object.freeze({
      ...config,
      trustedAudiences: Object.freeze([...(audiences ?? [])]),
    });

    this.issuer = this.issuerOrigin(config.issuer);
    this.redirectURI = this.callback(config.redirectURI, {
      operation: "client.configure",
      resourceID: "redirectURI",
    });
    this.frontchannelURI = this.frontchannelReceiver(config.frontchannelLogoutURI);
    this.clock = config.now ?? (() => Date.now());
    this.clockTolerance = this.tolerance(config.clockToleranceSeconds);
    this.checkClient(config);
  }
  /** 验证所接受的时钟差异，精确到整秒 */
  private tolerance(seconds: number | undefined): number {
    if (seconds === undefined) return 60;
    if (!Number.isInteger(seconds) || seconds < 0 || seconds > 300)
      throw new SdkError(ErrInputInvalid, {
        operation: "client.configure",
        resourceID: "clockToleranceSeconds",
      });
    return seconds;
  }
  /** 验证配置的签发方是否为真正的原产 */
  private issuerOrigin(raw: string): string {
    const context = { operation: "client.configure", resourceID: "issuer" };
    const issuer = this.safeURL(raw, context);
    if (issuer.search || issuer.hash || issuer.pathname !== "/" || raw !== issuer.origin)
      throw new SdkError(ErrIssuerInvalid, context);
    return issuer.origin;
  }
  /** 验证可选的前通道注销接收地址 */
  private frontchannelReceiver(raw: string | undefined): URL | undefined {
    if (!raw) return undefined;
    const context = {
      operation: "client.configure",
      resourceID: "frontchannelLogoutURI",
    };
    const front = this.safeURL(raw, context);

    // 前端退出接收页须与登录回调同源，预留的 iss 和 sid 由退出通知填写
    if (
      raw.includes("#") ||
      front.hash ||
      front.href.length > 2048 ||
      front.origin !== new URL(this.redirectURI).origin ||
      front.searchParams.has("iss") ||
      front.searchParams.has("sid")
    )
      throw new SdkError(ErrFrontchannelURIInvalid, context);
    return front;
  }
  /** 验证配置的客户端标识符 */
  private checkClient(config: Config): void {
    const { clientID } = config;
    if (
      typeof clientID !== "string" ||
      !clientID ||
      clientID.length > 2048 ||
      (clientID.length > 128 && !clientID.toLowerCase().startsWith("https://"))
    )
      throw new SdkError(ErrClientIDInvalid, {
        operation: "client.configure",
        resourceID: "clientID",
      });
  }
  /** 验证指定操作对应的协议地址 */
  safeURL(raw: string, context: SdkErrorContext): URL {
    let url: URL;
    try {
      url = new URL(raw);
    } catch (cause) {
      throw new SdkError(ErrURLInvalid, context, cause);
    }
    if (!trustedAddress(url, this.config.allowLocalHTTP)) throw new SdkError(ErrURLUnsafe, context);
    return url;
  }
  /** 验证已注册的名称为该操作的回调地址 */
  callback(raw: string, context: SdkErrorContext): string {
    const url = this.safeURL(raw, context);
    if (
      raw.includes("#") ||
      url.href !== raw ||
      /%(?![0-9a-f]{2})|;/i.test(url.search) ||
      callbackFields.some((field) => url.searchParams.has(field))
    )
      throw new SdkError(ErrCallbackInvalid, context);
    return raw;
  }
  /** 验证发现的签发方端点 */
  private endpoint(raw: unknown, field: string): string {
    const context = { operation: "issuer.discover", resourceID: field };
    const url = this.safeURL(string(raw, context), context);
    const validQuery =
      field === "authorization_endpoint" ? validAuthorisationQuery(url) : !url.search;
    if (url.origin !== this.issuer || url.href.includes("#") || !validQuery)
      throw new SdkError(ErrEndpointUntrusted, context);
    return url.href;
  }
  /** 发送请求并返回已接受的响应，无需解码 */
  private async exchange(request: IssuerRequest): Promise<HTTPResponse> {
    const context = { operation: request.operation };
    let response: HTTPResponse;
    try {
      response = await this.config.transport({
        url: request.url,
        method: request.method,
        headers: { Accept: "application/json", ...request.headers },
        ...(request.body !== undefined && { body: request.body }),
      });
    } catch (cause) {
      const categorised = errorAs(cause, SdkError);
      if (categorised) throw categorised.withContext(context);
      throw new SdkError(ErrNetworkError, context, cause);
    }

    if (response.status < 200 || response.status >= 300) throw this.rejection(response, context);
    return response;
  }
  /** 构建超出成功范围的响应时的净化拒绝处理 */
  private rejection(response: HTTPResponse, context: SdkErrorContext): RequestError {
    const header = response.headers?.["retry-after"];
    const retryAfter = parseRetryAfter(header ?? null, this.clock());
    return new RequestError(response.status, { body: response.body, retryAfter }, context);
  }
  /** 发送请求并解码其 JSON 对象响应 */
  async send(request: IssuerRequest): Promise<Record<string, unknown>> {
    const response = await this.exchange(request);
    return parse(response.body, { operation: request.operation });
  }

  /** 读取签发方的签名密钥及其缓存策略 */
  async signingKeys(url: string): Promise<{ keys: unknown; expiresAt: number }> {
    const context = { operation: "keys.load" };
    const started = this.clock();
    const response = await this.exchange({ ...context, method: "GET", url });
    return {
      keys: parse(response.body, context).keys,
      expiresAt: metadataExpiry(response.headers, started),
    };
  }

  /** 获取与访问令牌绑定的个人资料以及预期的账号信息 */
  async userInfo(accessToken: string, subject: string): Promise<Readonly<Record<string, unknown>>> {
    const context = { operation: "userinfo.read" };
    const doc = await this.discover();
    const data = await this.send({
      ...context,
      url: doc.userinfo_endpoint,
      method: "GET",
      headers: { Authorization: "Bearer " + accessToken },
    });
    if (data.sub !== subject) throw new SdkError(ErrSubjectMismatch, context);
    return Object.freeze(data);
  }

  /** 检索并验证签发方元数据 */
  async discover(): Promise<Readonly<Discovery>> {
    if (this.discovery && this.clock() < this.discovery.expires) return this.discovery.document;
    this.discovery = undefined;
    this.discoveryLoad ??= this.loadDiscovery().finally(() => {
      this.discoveryLoad = undefined;
    });
    return this.discoveryLoad;
  }
  /** 请求发现文档，并将每个端点与签发方关联起来 */
  private async loadDiscovery(): Promise<Readonly<Discovery>> {
    const context = { operation: "issuer.discover" };
    const started = this.clock();
    const response = await this.exchange({
      ...context,
      url: this.issuer + "/.well-known/openid-configuration",
      method: "GET",
    });
    const data = parse(response.body, context);

    // 对照配置的颁发者逐项验证发现端点，再按响应的缓存期限保存结果
    if (data.issuer !== this.issuer) throw new SdkError(ErrIssuerMismatch, context);

    const doc = { issuer: this.issuer } as Discovery;
    for (const field of endpoints) doc[field] = this.endpoint(data[field], field);
    const document = Object.freeze(doc);
    const expires = metadataExpiry(response.headers, started);
    if (expires > this.clock()) this.discovery = { document, expires };
    return document;
  }
  /** 在签发方撤销提供的刷新或访问凭据 */
  async revokeToken(token: string, operation = "token.revoke"): Promise<void> {
    const doc = await this.discover();
    const response = await this.exchange({
      operation,
      url: doc.revocation_endpoint,
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form({ client_id: this.config.clientID, token }),
    });
    if (response.status !== 200) throw new RequestError(response.status, {}, { operation });
  }
}

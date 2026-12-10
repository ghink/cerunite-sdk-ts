import type { TransactionStore } from "../transactions.js";

/** 定义有界传输请求 */
export type HTTPRequest = {
  url: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
};
/** 定义传输层响应 */
export type HTTPResponse = {
  /** 包含 HTTP 状态 */
  status: number;
  /** 包含响应正文作为文本 */
  body: string;
  /** 包含按小写名称分类的选答标头 */
  headers?: Record<string, string> | undefined;
};
/** 配置内置传输层 */
export type TransportOptions = {
  /** 限制每个请求的请求时间，单位为毫秒，范围从 1000 到 120000 */
  timeoutMs?: number;
};
/** 定义有界签发方请求传输层 */
export type Transport = (request: HTTPRequest) => Promise<HTTPResponse>;
/** 描述一个 RSA JSON Web 密钥 */
export interface RSAJWK {
  /** 为键类型命名 */
  kty?: string;
  /** 包含 base64url 公共模数 */
  n?: string;
  /** 包含 base64url 公共指数 */
  e?: string;
  /** 包含私有指数，验证密钥必须省略该指数 */
  d?: string;
  /** 将签名算法与密钥关联的名称进行命名 */
  alg?: string;
  /** 指定要使用的公共密钥 */
  use?: string;
  /** 列出允许使用该密钥的操作 */
  key_ops?: string[];
}
/** 为客户端运行时提供加密操作支持 */
export interface CryptoAdapter {
  /** 生成加密安全的随机字节 */
  randomBytes(length: number): Promise<Uint8Array>;
  /** 计算 SHA-256 摘要 */
  sha256(message: Uint8Array): Promise<Uint8Array>;
  /** 验证 RS256 签名 */
  verifyRS256(key: RSAJWK, message: Uint8Array, signature: Uint8Array): Promise<boolean>;
}
/** 包含经过验证的 ID 令牌声明 */
export type IDClaims = Readonly<{
  sid?: string;
  iss: string;
  sub: string;
  aud: string | readonly string[];
  exp: number;
  iat: number;
  nonce?: string;
  azp?: string;
  auth_time?: number;
  [name: string]: unknown;
}>;
/** 包含验证后的令牌响应 */
export type Tokens = Readonly<{
  accessToken: string;
  refreshToken?: string;
  idToken: string;
  expiresAt: number;
  claims: IDClaims;
}>;
/** 选择登录请求中指定的签发方交互 */
export type LoginPrompt = "none" | "login" | "consent" | "select_account";
/** 配置登录的标准授权请求参数 */
export type LoginOptions = {
  /** 列出请求的身份范围 */
  scopes?: string[];
  /** 选择无声、强制、授权同意或账号选择式交互 */
  prompt?: LoginPrompt;
  /** 向签发方建议登录标识符 */
  loginHint?: string;
  /** 列出优先顺序中的首选接口语言 */
  uiLocales?: string[];
  /** 限制接受的身份验证时间（以秒为单位） */
  maxAge?: number;
  /** 在登录完成后返回不透明的应用状态 */
  appState?: string;
};
/** 包含已完成登录的验证令牌和应用状态 */
export type LoginCompletion = Readonly<{
  /** 包含验证后的令牌响应 */
  tokens: Tokens;
  /** 返回登录开始时提供的应用状态 */
  appState?: string;
}>;
/** 定义原生账号交互请求 */
export type MiniInteractionInput = {
  action:
    | "inspect"
    | "restart"
    | "send_code"
    | "verify_code"
    | "verify_mfa"
    | "confirm_link"
    | "confirm_create";
  identifier?: string;
  challenge_id?: string;
  code?: string;
  confirmation_token?: string;
};
/** 描述下一个本地账号交互阶段 */
export type MiniInteraction = {
  status: "pending" | "ready";
  step?: "contact_required" | "code_required" | "mfa_required" | "confirm_link" | "confirm_create";
  identifier?: string;
  challenge_id?: string;
  confirmation_token?: string;
  platform?: string;
  scopes?: string[];
  client?: MiniInteractionClient;
  account?: { uid: string; display_name: string };
};
/** 描述了在原生账号交互中显示的应用 */
export type MiniInteractionClient = {
  /** 标识应用 */
  client_id: string;
  /** 包含应用名称 */
  name: string;
  /** 将语言标签映射到翻译后的应用名称 */
  name_i18n?: Record<string, string> | null;
  /** 包含应用外观和策略链接 */
  branding?: MiniInteractionBranding;
};
/** 描述一个应用的外观和策略链接 */
export type MiniInteractionBranding = {
  /** 包含界面中显示的名称 */
  display_name?: string;
  /** 将语言标签映射到已翻译的品牌名称 */
  display_name_i18n?: Record<string, string> | null;
  /** 定位应用标志 */
  logo_url?: string;
  /** 查找适用于深色背景的徽标变体 */
  dark_logo_url?: string;
  /** 查找服务条款 */
  terms_url?: string;
  /** 查找隐私政策 */
  privacy_url?: string;
};
/** 定义期望的支持身份和作用域 */
export type ImpersonationOptions = {
  /** 从应用的受信任支持工作流程中命名预期的账号 */
  subject: string;
  /** 从应用的信任支持工作流程中命名预期的运算符 */
  actor: string;
  scopes?: string[];
};
/** 提供支持事务凭证和有效期 */
export type ImpersonationRequest = Readonly<{
  state: string;
  clientID: string;
  subject: string;
  actor: string;
  scopes: readonly string[];
  codeChallenge: string;
  expiresAt: number;
}>;
/** 包含已验证的会话元数据 */
export type ImpersonationInfo = Readonly<{
  subject: string;
  actor: string;
  scopes: readonly string[];
  expiresAt: number;
}>;
/** 提供临时支持访问会话 */
export interface ImpersonationSession {
  /** 包含已验证的支持身份、作用域和本地截止日期 */
  readonly info: ImpersonationInfo;
  /** 检索并验证当前账号信息 */
  userInfo(): Promise<Readonly<Record<string, unknown>>>;
  /** 立即禁止进一步使用，并在重试失败的情况下撤销访问权限 */
  close(): Promise<void>;
  /** 在不向签发方撤销的情况下，丢弃本地访问权限 */
  forget(): void;
}
/** 定义签发方、传输层以及事务配置 */
export type Config = {
  frontchannelLogoutURI?: string;
  issuer: string;
  clientID: string;
  /** 列出 ID 令牌除 clientID 外允许的其他受众 */
  trustedAudiences?: readonly string[];
  redirectURI: string;
  crypto: CryptoAdapter;
  transport: Transport;
  transactions?: TransactionStore;
  allowLocalHTTP?: boolean;
  now?: () => number;
  /** 设置令牌时间的接受时钟差异，单位为秒，范围从 0 到 300 */
  clockToleranceSeconds?: number;
};

/** 包含经过验证的签发方元数据 */
export type Discovery = {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint: string;
  revocation_endpoint: string;
  end_session_endpoint: string;
};

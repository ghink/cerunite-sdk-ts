/** 提供受限的非敏感 SDK 操作环境 */
export interface SdkErrorContext {
  /** 标识失败的 SDK 操作 */
  operation?: string | undefined;
  /** 在不包含私有请求数据的情况下识别受影响的资源 */
  resourceID?: string | undefined;
}

/** 选择了一个 SDK 错误类别，并为其命名，以便与已加载的构建版本进行匹配 */
export type SdkErrorClass<T extends SdkError> = (abstract new (...args: never[]) => T) & {
  /** 独立于构造器身份独立命名错误类 */
  readonly kind?: string;
};

const causes = new WeakMap<Error, unknown>();
const faultBrand = Symbol.for("cerunite.sdk.fault");
const errorBrand = Symbol.for("cerunite.sdk.error");

/** 识别不同模块构建中的 SDK 值 */
function branded(value: unknown, brand: symbol): value is object {
  return typeof value === "object" && value !== null && Reflect.get(value, brand) === true;
}

/** 通过稳定的协议密钥匹配特定的错误类型 */
function sameFault(value: unknown, fault: SdkFault): boolean {
  return (
    branded(value, faultBrand) &&
    branded(fault, faultBrand) &&
    Reflect.get(value, "key") === fault.key
  );
}

/** 无需依赖构建的构造函数身份，就能识别 SDK 错误链 */
function sdkError(value: unknown): value is SdkError {
  return branded(value, errorBrand);
}

/** 将加载的任何构建中声明的类名与错误进行匹配 */
function sameKind(value: object, type: SdkErrorClass<SdkError>): boolean {
  if (!Object.prototype.hasOwnProperty.call(type, "kind")) return false;
  let current: unknown = value.constructor;
  while (typeof current === "function") {
    if (Reflect.get(current, "kind") === type.kind) return true;
    current = Object.getPrototypeOf(current);
  }
  return false;
}

/** 保留有限的操作和资源标识符 */
function identifier(value: string | undefined): string | undefined {
  return value && /^[a-zA-Z0-9_.-]{1,128}$/.test(value) ? value : undefined;
}

/** 在从任何已加载的构建中查找 SDK 错误链中某个类的第一个错误 */
export function errorAs<T extends SdkError>(value: unknown, type: SdkErrorClass<T>): T | undefined {
  const visited = new Set<unknown>();
  let current = value;
  while (sdkError(current) && !visited.has(current)) {
    if (current instanceof type || sameKind(current, type)) return current as T;
    visited.add(current);
    current = current.cause;
  }
  return undefined;
}

/** 标识一个稳定的 SDK 故障类别 */
export class SdkFault extends Error {
  /** 创建具有公共信息的稳定类别 */
  constructor(
    /** 独立于消息来识别类别 */
    readonly key: string,
    message: string = key.replace(/_/g, " "),
  ) {
    super(message);
    this.name = "SdkFault";
    Object.defineProperty(this, faultBrand, { value: true });
  }
}

/** 保留一个稳定的故障类别及其私有的上游错误原因 */
export class SdkError extends Error {
  /** 为在已加载的构建之间匹配此错误类命名 */
  static readonly kind: string = "sdk";
  /** 包含有界公共操作和资源标识符 */
  readonly context: Readonly<SdkErrorContext>;
  /** 创建一个具有有限上下文的失败，并可选提供上游错误原因 */
  constructor(
    /** 对程序处理中的失败进行分类 */
    readonly fault: SdkFault,
    context: SdkErrorContext = {},
    cause?: unknown,
  ) {
    super(fault.message);
    this.name = "SdkError";
    Object.defineProperty(this, errorBrand, { value: true });
    this.context = Object.freeze({
      operation: identifier(context.operation),
      resourceID: identifier(context.resourceID),
    });
    causes.set(this, cause === undefined ? fault : cause);
  }
  /** 返回原始的失败信息，用于明确的诊断检查 */
  override get cause(): unknown {
    return causes.get(this);
  }
  /** 在 SDK 错误链的任何位置与稳定类别匹配 */
  is(fault: SdkFault): boolean {
    const visited = new Set<unknown>();
    if (sameFault(this.fault, fault)) return true;
    visited.add(this);
    let current: unknown = this.cause;
    while (sdkError(current) && !visited.has(current)) {
      // 沿错误的原因链寻找同一错误标识，遇到已经访问的对象时结束遍历
      if (sameFault(current.fault, fault)) return true;
      visited.add(current);
      current = current.cause;
    }
    return sameFault(current, fault);
  }
  /** 找到该错误链中第一个类的错误 */
  as<T extends SdkError>(type: SdkErrorClass<T>): T | undefined {
    return errorAs(this, type);
  }
  /** 为这个错误类创建包装器，以增加上下文信息 */
  protected derive(context: SdkErrorContext): SdkError {
    return new SdkError(this.fault, context, this);
  }
  /** 在保持类和链的同时，添加有界操作和资源上下文 */
  withContext(context: SdkErrorContext): this {
    return this.derive({ ...this.context, ...context }) as this;
  }
  /** 在保持类和链不变的情况下添加资源标识符 */
  withResourceID(resourceID: string): this {
    return this.withContext({ resourceID });
  }
  /** 将公共诊断信息序列化，但不暴露上游错误原因 */
  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      key: this.fault.key,
      message: this.message,
      operation: this.context.operation,
      resource_id: this.context.resourceID,
    };
  }
}

/** 创建具有稳定键的不可变故障类别 */
function fault(key: string): Readonly<SdkFault> {
  return Object.freeze(new SdkFault(key));
}

/** ErrAccessTokenHashMismatch 表示访问令牌的哈希值与身份令牌的哈希值不匹配 */
export const ErrAccessTokenHashMismatch = fault("access_token_hash_mismatch");
/** ErrAccountSelectionRequired 表示签发方无法静默完成的一个账号选择 */
export const ErrAccountSelectionRequired = fault("account_selection_required");
/** ErrAuthenticationAgeExceeded 表示一种身份验证年龄超过了请求的最大允许年龄 */
export const ErrAuthenticationAgeExceeded = fault("authentication_age_exceeded");
/** ErrAuthorisationDenied 表示账号持有人或签发方拒绝的授权 */
export const ErrAuthorisationDenied = fault("authorisation_denied");
/** ErrAuthorisationFailed 表示签发方因其他原因拒绝了某个授权请求 */
export const ErrAuthorisationFailed = fault("authorisation_failed");
/** ErrCallbackInvalid 标识了一个配置或接收到的回调地址，该地址是不可接受的 */
export const ErrCallbackInvalid = fault("callback_invalid");
/** ErrCallbackMismatch 表示接收到的回调地址与已注册的回调地址不符 */
export const ErrCallbackMismatch = fault("callback_mismatch");
/** ErrClientIDInvalid 表示缺少或过大的配置客户端标识符 */
export const ErrClientIDInvalid = fault("client_id_invalid");
/** ErrConsentRequired 表示签发方无法无声地获得授权同意 */
export const ErrConsentRequired = fault("consent_required");
/** ErrCryptoError 表示摘要或凭证计算失败 */
export const ErrCryptoError = fault("crypto_error");
/** ErrEncodingInvalid 标识了一个非规范化的无填充 base64url 值 */
export const ErrEncodingInvalid = fault("encoding_invalid");
/** ErrEndpointUntrusted 标识了超出配置签发方范围的端点 */
export const ErrEndpointUntrusted = fault("endpoint_untrusted");
/** ErrFrontchannelNotConfigured 表示了一个前端通道请求，该请求没有配置接收者地址 */
export const ErrFrontchannelNotConfigured = fault("frontchannel_not_configured");
/** ErrFrontchannelRequestInvalid 标识了一个与接收方或签发方不匹配的前通道请求 */
export const ErrFrontchannelRequestInvalid = fault("frontchannel_request_invalid");
/** ErrFrontchannelURIInvalid 标识了一个配置的前通道接收地址，该地址是不可接受的 */
export const ErrFrontchannelURIInvalid = fault("frontchannel_uri_invalid");
/** ErrIDTokenClaimsInvalid 用于识别通过签发方、受众、nonce 或生命周期检查后失败的 ID 令牌声明 */
export const ErrIDTokenClaimsInvalid = fault("id_token_claims_invalid");
/** ErrIDTokenExpired 标识了一个本地时钟显示其有效期已过的 ID 令牌 */
export const ErrIDTokenExpired = fault("id_token_expired");
/** ErrIDTokenInvalid 标识了一个格式、标头或签名无效的 ID 令牌 */
export const ErrIDTokenInvalid = fault("id_token_invalid");
/** ErrIDTokenNotYetValid 标识一个 ID 令牌，该令牌仅在本地时钟时间之后才被签发或有效 */
export const ErrIDTokenNotYetValid = fault("id_token_not_yet_valid");
/** ErrImpersonationEnded 标识已结束或过期的支持会话 */
export const ErrImpersonationEnded = fault("impersonation_ended");
/** ErrImpersonationForgotten 表示在撤销之前被本地丢弃的会话支持 */
export const ErrImpersonationForgotten = fault("impersonation_forgotten");
/** ErrImpersonationIdentityMismatch 表示一个支持个人资料与预期的身份不匹配 */
export const ErrImpersonationIdentityMismatch = fault("impersonation_identity_mismatch");
/** ErrImpersonationInvalid 用于识别无效的支持身份、状态或工单 */
export const ErrImpersonationInvalid = fault("impersonation_invalid");
/** ErrImpersonationResponseInvalid 标识了超出预期契约的支持令牌响应 */
export const ErrImpersonationResponseInvalid = fault("impersonation_response_invalid");
/** ErrImpersonationScopeInvalid 标识了未被允许或未按请求授予的支持范围 */
export const ErrImpersonationScopeInvalid = fault("impersonation_scope_invalid");
/** ErrInputInvalid 表示调用应用程序提供的参数无效 */
export const ErrInputInvalid = fault("input_invalid");
/** ErrInteractionRequired 表示签发方无法静默完成的互动 */
export const ErrInteractionRequired = fault("interaction_required");
/** ErrIssuerInvalid 表示配置的签发方地址与可信源不完全匹配 */
export const ErrIssuerInvalid = fault("issuer_invalid");
/** ErrIssuerMismatch 表示响应或令牌的签发方与预期不符 */
export const ErrIssuerMismatch = fault("issuer_mismatch");
/** ErrJWKSInvalid 标识了一个格式错误或包含不可接受密钥的签发方密钥集 */
export const ErrJWKSInvalid = fault("jwks_invalid");
/** ErrJWKSRefreshLimited 表示由于本地重试限制，签名密钥的获取被拒绝 */
export const ErrJWKSRefreshLimited = fault("jwks_refresh_limited");
/** ErrLoginRequired 标识了一个无法由签发方静默完成的登录操作 */
export const ErrLoginRequired = fault("login_required");
/** ErrLogoutStateUnavailable 表示已关闭或无法继续维护的注销协调机制 */
export const ErrLogoutStateUnavailable = fault("logout_state_unavailable");
/** ErrLogoutStorageLimit 标识已达到其条目限制的注销协调存储 */
export const ErrLogoutStorageLimit = fault("logout_storage_limit");
/** ErrLogoutStorageUnavailable 表示在注销协调过程中，浏览器存储或事件缺失 */
export const ErrLogoutStorageUnavailable = fault("logout_storage_unavailable");
/** 识别不支持的本地账号交互操作 */
export const ErrMiniInteractionInvalid = fault("mini_interaction_invalid");
/** ErrNetworkError 在收到响应之前识别传输层故障 */
export const ErrNetworkError = fault("network_error");
/** ErrNetworkTimeout 标识了一个超过其截止时间的请求 */
export const ErrNetworkTimeout = fault("network_timeout");
/** ErrPlatformCodeInvalid 标识了缺失或格式错误的平台登录代码 */
export const ErrPlatformCodeInvalid = fault("platform_code_invalid");
/** ErrPlatformLoginFailed 标识了一个报告失败的平台登录桥接 */
export const ErrPlatformLoginFailed = fault("platform_login_failed");
/** ErrPlatformLoginTimeout 标识了一个未能及时回复的平台登录桥接 */
export const ErrPlatformLoginTimeout = fault("platform_login_timeout");
/** ErrRateLimited 表示由签发方配额拒绝的请求 */
export const ErrRateLimited = fault("rate_limited");
/** ErrRedirectForbidden 表示尝试进行重定向的响应 */
export const ErrRedirectForbidden = fault("redirect_forbidden");
/** ErrRefreshAlreadyUsed 标识了一个已经交换或被拒绝的刷新凭据 */
export const ErrRefreshAlreadyUsed = fault("refresh_already_used");
/** ErrRefreshLimit 表示并发的刷新操作过多 */
export const ErrRefreshLimit = fault("refresh_limit");
/** ErrRefreshUnavailable 标识了无法被该客户端刷新的令牌 */
export const ErrRefreshUnavailable = fault("refresh_unavailable");
/** ErrRefreshUncertain 标识了一种刷新交换，其签发方的处理结果未知 */
export const ErrRefreshUncertain = fault("refresh_uncertain");
/** ErrRequestFailed 表示签发方拒绝了某个请求 */
export const ErrRequestFailed = fault("request_failed");
/** ErrRequestHeaderInvalid 标识了原生桥不得发送的传输层请求头 */
export const ErrRequestHeaderInvalid = fault("request_header_invalid");
/** ErrRequestTooLarge 表示请求体超过了传输层的限制 */
export const ErrRequestTooLarge = fault("request_too_large");
/** ErrResponseEncodingInvalid 标识了一个不符合严格 UTF-8 编码的响应体 */
export const ErrResponseEncodingInvalid = fault("response_encoding_invalid");
/** ErrResponseInvalid 标识了超出预期契约的签发方响应 */
export const ErrResponseInvalid = fault("response_invalid");
/** ErrResponseTooLarge 表示响应体超过了传输层的限制 */
export const ErrResponseTooLarge = fault("response_too_large");
/** ErrResultMismatch 表示一个原生登录结果与其事务结果不匹配 */
export const ErrResultMismatch = fault("result_mismatch");
/** ErrScopeInvalid 标识了缺失、重复或不受支持的请求身份范围 */
export const ErrScopeInvalid = fault("scope_invalid");
/** ErrSecureRandomFailed 标识了一个报告了失败的平台随机源 */
export const ErrSecureRandomFailed = fault("secure_random_failed");
/** ErrSecureRandomTimeout 标识了一个未能及时响应的平台随机源 */
export const ErrSecureRandomTimeout = fault("secure_random_timeout");
/** ErrSecureRandomUnavailable 表示缺少或无法使用的加密随机源 */
export const ErrSecureRandomUnavailable = fault("secure_random_unavailable");
/** ErrSessionChanged 表示在操作过程中，某个浏览器会话被替换或终止 */
export const ErrSessionChanged = fault("session_changed");
/** ErrSessionLoggedOut 用于识别已经登出会话的令牌 */
export const ErrSessionLoggedOut = fault("session_logged_out");
/** ErrSessionMissing 标识了一个需要当前浏览器会话的操作 */
export const ErrSessionMissing = fault("session_missing");
/** ErrSessionTokensUnverified 标识了客户端未验证的令牌 */
export const ErrSessionTokensUnverified = fault("session_tokens_unverified");
/** ErrSigningKeyUnknown 表示由签发方未发布的密钥签署的 ID 令牌 */
export const ErrSigningKeyUnknown = fault("signing_key_unknown");
/** ErrStateMismatch 标识了缺失或格式错误的回调状态 */
export const ErrStateMismatch = fault("state_mismatch");
/** ErrSubjectMismatch 表示某个个人资料或令牌属于另一个账号 */
export const ErrSubjectMismatch = fault("subject_mismatch");
/** ErrTokenRecoveryBusy 表示正在进行的恢复操作已经启动 */
export const ErrTokenRecoveryBusy = fault("token_recovery_busy");
/** ErrTokenRecoveryClosed 标识了一种不再允许验证的恢复状态 */
export const ErrTokenRecoveryClosed = fault("token_recovery_closed");
/** ErrTokenResponseInvalid 标识了一个类型、生命周期或凭据无效的令牌响应 */
export const ErrTokenResponseInvalid = fault("token_response_invalid");
/** ErrTokenVerificationPending 表示已颁发的凭据正在等待身份验证 */
export const ErrTokenVerificationPending = fault("token_verification_pending");
/** ErrTransactionBusy 标识了一个正在进行操作的原生事务 */
export const ErrTransactionBusy = fault("transaction_busy");
/** ErrTransactionInvalid 标识了一个存储中的事务，该事务未能通过绑定、截止日期或格式验证 */
export const ErrTransactionInvalid = fault("transaction_invalid");
/** ErrTransactionLimit 标识了一个已达到其条目限制的事务存储 */
export const ErrTransactionLimit = fault("transaction_limit");
/** ErrTransactionMissing 标识了一种缺失、过期或已被消耗的事务 */
export const ErrTransactionMissing = fault("transaction_missing");
/** ErrTransactionStorageUnavailable 表示无法使用的事务存储 */
export const ErrTransactionStorageUnavailable = fault("transaction_storage_unavailable");
/** ErrURLInvalid 标识了一个无法解析的地址 */
export const ErrURLInvalid = fault("url_invalid");
/** ErrURLUnsafe 标识一个地址，该地址可能包含凭据，或者没有使用允许的安全方案 */
export const ErrURLUnsafe = fault("url_unsafe");
/** ErrVerificationKeyInvalid 标识出一个不是公共 RSA 密钥的验证密钥 */
export const ErrVerificationKeyInvalid = fault("verification_key_invalid");
/** ErrWebCryptoUnavailable 表示运行环境没有 Web Crypto 支持 */
export const ErrWebCryptoUnavailable = fault("web_crypto_unavailable");
/** Err 微信 RedirectControlUnavailable 标识了一个无法拒绝重定向的微信运行环境 */
export const ErrWechatRedirectControlUnavailable = fault("wechat_redirect_control_unavailable");

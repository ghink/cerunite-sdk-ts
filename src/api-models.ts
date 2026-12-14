/** 描述公共账号资料 */
export interface AccountUser {
  /** 包含可选的账号登录名称 */
  username: string | null;
  /** 包含公共自定义个人资料字段 */
  profile: Record<string, unknown>;
  /** 使用其公共标识符来识别账号 */
  uid: string;
  /** 包含账号电子邮件地址 */
  email: string | null;
  /** 包含账号电话号码 */
  phone: string | null;
  /** 查找账号头像图片 */
  avatar_url: string;
  /** 包含界面中显示的名称 */
  display_name: string;
  /** 报告访问是否被禁用 */
  disabled: boolean;
  /** 报告该账号是否拥有管理员权限 */
  admin: boolean;
  /** 报告是否注册了基于时间的第二因素 */
  totp_enabled: boolean;
  /** 是否账号有永久密码 */
  has_password: boolean;
  /** 记录资源创建的时间 */
  created_at: string;
  /** 标识个人资料的最新版本 */
  updated_at?: string;
}
/** 描述一个浏览器会话及其 CSRF 令牌 */
export interface SessionResult {
  /** 包含由此操作建立的账号资料 */
  user: AccountUser | null;
  /** 携带用于受保护操作的浏览器令牌 */
  csrf_token: string;
  /** 描述当前浏览器的身份验证权限 */
  session?: SessionSummary;
}
/** 描述下一个身份验证步骤 */
export interface LoginResult {
  /** 包含由此操作建立的账号资料 */
  user?: AccountUser;
  /** 携带用于受保护操作的浏览器令牌 */
  csrf_token?: string;
  /** 报告是否需要更改密码以完成登录 */
  password_change_required?: boolean;
  /** 表示是否必须核验额外的身份验证因素 */
  mfa_required?: boolean;
  /** 标识需要完成的验证质询 */
  challenge_id?: string;
  /** 描述当前浏览器的身份验证权限 */
  session?: SessionSummary;
}
/** 完成身份验证电子邮件链接的结果 */
export interface LinkCompletionResult extends LoginResult {
  /** 报告称，链接取代了密码，导致浏览器处于注销状态 */
  password_reset?: boolean;
}
/** 描述一个已配置的验证提供程序 */
export interface CaptchaConfig {
  /** 选择配置的人类验证提供程序 */
  provider: "turnstile" | "geetest";
  /** 包含公共验证提供程序标识符 */
  public_key: string;
}
/** 携带身份验证请求的验证凭证 */
export interface CaptchaProof {
  /** 选择配置的人类验证提供程序 */
  provider: "turnstile" | "geetest";
  /** 携带此操作的秘密凭证令牌 */
  token?: string;
  /** 携带 GeeTest 质询标识符 */
  lot_number?: string;
  /** 携带 GeeTest 验证结果 */
  captcha_output?: string;
  /** 携带 GeeTest 签名的验证令牌 */
  pass_token?: string;
  /** 记录 GeeTest 凭证生成时间 */
  gen_time?: string;
}
/** 描述公共品牌和身份验证设置 */
export interface PublicConfig {
  /** 描述了可用的联系验证投递目的 */
  message_delivery?: MessageDeliveryAvailability;
  /** 报告已管理的头像上传是否可用 */
  avatar_upload_enabled: boolean;
  /** 描述了配置好的人类验证质询 */
  captcha: CaptchaConfig | null;
  /** 选择默认接口和消息语言 */
  default_locale: string;
  /** 查找主要实例标志 */
  brand_logo_url: string;
  /** 查找适用于深色背景的实例徽标变体 */
  brand_logo_light_url: string;
  /** 查找浏览器标签页图标 */
  brand_favicon_url: string;
  /** 包含默认实例标语 */
  brand_tagline: string;
  /** 包含默认实例的显示名称 */
  brand_name: string;
  /** 将语言标签映射到已翻译的实例名称 */
  brand_name_i18n: Record<string, string> | null;
  /** 将语言标签映射到已翻译的实例标签行 */
  brand_tagline_i18n: Record<string, string> | null;
  /** 查找服务条款 */
  terms_url: string;
  /** 查找隐私政策 */
  privacy_url: string;
  /** 规定最低密码长度 */
  password_min_length: number;
  /** 控制新账号注册是否可用 */
  registration: boolean;
  /** 有可用验证码渠道时，决定登录页首先显示的表单 */
  login_preference: "password" | "code";
  /** 报告电子邮件身份验证是否可用 */
  email_enabled: boolean;
  /** 报告是否支持短信认证 */
  sms_enabled: boolean;
  /** 查找账号中心 */
  account_url: string;
}
/** 描述一个账号删除审查 */
export interface AccountDeletionRequest {
  /** 在其资源集合中识别记录 */
  id: string;
  /** 标识请求删除的账号 */
  user_uid: string;
  /** 报告当前的交互或资源状态 */
  status: "pending" | "approved" | "rejected" | "withdrawn";
  /** 包含对被拒绝的删除请求的解释 */
  rejection_reason: string;
  /** 标识了审核删除请求的管理员 */
  reviewer_uid: string;
  /** 记录资源创建的时间 */
  created_at: string;
  /** 记录删除请求的处理情况 */
  reviewed_at: string | null;
  /** 撤销删除请求时记录 */
  withdrawn_at: string | null;
}
/** 描述已与账号提供方注册的应用程序 */
export interface Application {
  /** 标识保存的应用配置 */
  revision: number;
  /** 配置特定应用的投递路由和消息模板 */
  messaging: ApplicationMessaging;
  /** 标识 Cerunite 应用 */
  client_id: string;
  /** 包含此资源的显示标签 */
  name: string;
  /** 将语言标签映射到翻译后的应用名称 */
  name_i18n: Record<string, string> | null;
  /** 选择应用平台和交互模型 */
  application_type: "traditional_web" | "spa" | "native" | "wechat_mini" | "alipay_mini";
  /** 选择应用身份验证类别 */
  kind: "public" | "confidential";
  /** 列出已注册的授权回调地址 */
  redirect_uris: string[];
  /** 列出注销后已注册的回邮地址 */
  post_logout_redirect_uris: string[];
  /** 列出应用可以请求的权限范围 */
  allowed_scopes: string[];
  /** 报告访问是否被禁用 */
  disabled: boolean;
  /** 记录资源创建的时间 */
  created_at: string;
  /** 包含默认应用描述 */
  description: string;
  /** 将语言标签映射到翻译后的应用描述 */
  description_i18n: Record<string, string> | null;
  /** 配置应用外观和策略链接 */
  branding: ApplicationBranding;
  /** 报告该应用是否使用了发现的元数据 */
  dynamic: boolean;
  /** 控制应用程序是否可以使用设备授权 */
  allow_device_authorization: boolean;
  /** 控制应用程序是否可以接收支持访问权限 */
  allow_impersonation: boolean;
  /** 查找应用浏览器注销通知端点 */
  frontchannel_logout_uri: string;
  /** 控制浏览器注销通知是否包含会话标识符 */
  frontchannel_logout_session_required: boolean;
  /** 查找应用服务器注销通知端点 */
  backchannel_logout_uri: string;
  /** 控制服务器注销通知是否包含会话标识符 */
  backchannel_logout_session_required: boolean;
  /** 指定访问令牌的有效期，以秒为单位 */
  access_token_seconds: number;
  /** 指定身份令牌的有效期，单位为秒 */
  id_token_seconds: number;
  /** 指定刷新令牌的有效期，单位为天数 */
  refresh_token_days: number;
  /** 限制应用程序接受的身份验证的年龄 */
  max_session_age_seconds: number;
  /** 控制对 PKCE 要求的允许应用例外 */
  allow_without_pkce: boolean;
  /** 需要另一个验证因素才能进行应用认证 */
  require_mfa: boolean;
}
/** 描述已注册应用目录中的一个应用 */
export type ApplicationSummary = Pick<
  Application,
  | "client_id"
  | "name"
  | "name_i18n"
  | "application_type"
  | "kind"
  | "disabled"
  | "redirect_uris"
  | "allowed_scopes"
  | "allow_impersonation"
  | "created_at"
>;
/** 描述第三方平台是否配置用于委托式小程序授权 */
export interface PlatformProvider {
  /** 选择外部小程序身份平台 */
  platform: "wechat" | "alipay";
  /** 报告是否配置了有效的平台凭据 */
  configured: boolean;
  /** 标识委托的平台组件 */
  component_app_id: string;
}
/** 未使用凭据的平台连接 */
export interface MiniProgramConnection {
  /** 在其资源集合中识别记录 */
  id: string;
  /** 标识 Cerunite 应用 */
  client_id: string;
  /** 选择外部小程序身份平台 */
  platform: "wechat" | "alipay";
  /** 标识已与外部平台注册的应用 */
  app_id: string;
  /** 选择拥有的凭据或委托的平台授权 */
  access_mode: "direct" | "delegated";
  /** 报告当前的交互或资源状态 */
  status: "pending" | "authorized" | "active" | "revoked";
  /** 标识当前连接权限版本 */
  authority_epoch: number;
  /** 标识委托的平台组件 */
  component_app_id: string;
  /** 包含此资源的显示标签 */
  name: string;
  /** 当平台授权被接受时记录 */
  authorized_at: string | null;
  /** 记录最新的平台授权验证尝试 */
  last_checked_at: string | null;
  /** 报告最新的平台授权验证结果 */
  last_check_result: string;
  /** 记录资源创建的时间 */
  created_at: string;
  /** 记录资源最后一次更改的时间 */
  updated_at: string;
}
/** 描述了已注册的小程序连接及其平台提供方的页面 */
export interface MiniProgramConnectionPage {
  /** 包含请求页面上的连接信息 */
  items: MiniProgramConnection[];
  /** 列出平台适配器及其配置可用性 */
  providers: PlatformProvider[];
  /** 报告匹配连接的总数 */
  total: number;
  /** 标识返回的页面，从一开始计数 */
  page: number;
  /** 报告一个完整页面持有多少连接 */
  page_size: number;
}
/** 携带所属小程序的服务器端凭据 */
export interface DirectMiniProgramInput {
  /** 选择外部小程序身份平台 */
  platform: "wechat" | "alipay";
  /** 标识已与外部平台注册的应用 */
  app_id: string;
  /** 标识现有的平台连接以进行更新 */
  connection_id?: string;
  /** 标识当前连接权限版本 */
  authority_epoch?: number;
  /** 提供所拥有的微信应用密钥 */
  app_secret?: string;
  /** 提供所拥有的支付宝应用签名密钥 */
  private_key?: string;
  /** 提供可信的支付宝响应验证密钥 */
  public_key?: string;
}
/** 描述了一页结果 */
export interface Page<T> {
  /** 包含此收集操作返回的记录 */
  items: T[];
  /** 报告匹配记录的总数 */
  total: number;
  /** 标识返回的页面，从一开始计数 */
  page: number;
  /** 报告一整页包含多少条记录 */
  page_size: number;
}
/** 结束浏览器会话的结果 */
export interface LogoutResult {
  /** 报告写操作成功完成 */
  ok?: boolean;
  /** 定位浏览器注销流程以继续 */
  logout_url?: string;
}
/** 表示可扩展的 JSON 值 */
export type JSONValue =
  | null
  | boolean
  | number
  | string
  | JSONValue[]
  | {
      [key: string]: JSONValue;
    };
/** 成功的写操作 */
export interface MutationResult {
  /** 报告写操作成功完成 */
  ok: boolean;
}
/** 描述当前浏览器会话的重新身份验证 */
export interface ReauthenticationResult extends MutationResult {
  /** 为同一受众提供与替换会话绑定的 CSRF 令牌 */
  csrf_token: string;
}
/** 描述一个排队中的投递过程 */
export interface QueuedResult {
  /** 报告投递任务是否被排队 */
  queued: boolean;
}
/** 标识一个验证质询 */
export interface ChallengeResult {
  /** 标识需要完成的验证质询 */
  challenge_id: string;
}
/** 标识一个确认质询以及接收该质询的联系人 */
export interface ContactChallengeResult extends ChallengeResult {
  /** 指定接收代码的联系人类型 */
  channel: "email" | "phone";
}
/** 提供用于更新最新身份验证的凭据 */
export interface ReauthenticationInput {
  /** 为拥有该账号的用户提供当前密码 */
  password?: string;
  /** 为已注册的账号提供第二因素代码 */
  code?: string;
  /** 标识发给无密码账号的质询信息 */
  challenge_id?: string;
  /** 提供为联系质询而交付的代码 */
  contact_code?: string;
}
/** 选择接收确认代码的联系人 */
export interface ReauthenticationCodeInput {
  /** 选择首选的联系方式 */
  channel?: "email" | "phone";
}
/** 描述浏览器会话的身份验证元数据 */
export interface SessionSummary {
  /** 在其资源集合中识别记录 */
  id: string;
  /** 标识由会话授予的浏览器权限 */
  audience: string;
  /** 描述了用于会话的身份验证方法 */
  method: string;
  /** 报告会话是否包含二次验证因素 */
  mfa: boolean;
  /** 记录身份验证凭证建立的时间 */
  auth_time: string;
  /** 记录资源或权限的到期时间 */
  expires_at: string;
}
/** 描述一个粗略的会话位置 */
export interface SessionLocation {
  /** 使用国家代码识别粗略的会话国家 */
  country_code: string;
  /** 将语言标签映射到翻译后的地点名称 */
  names: Record<string, string>;
}
/** 描述了账号中心中列出的会话 */
export interface AccountSession extends Omit<SessionSummary, "auth_time"> {
  /** 记录资源创建的时间 */
  created_at: string;
  /** 记录可信客户端网络地址 */
  ip: string;
  /** 记录客户端软件标识 */
  user_agent: string;
  /** 包含为会话推断出的粗略位置 */
  location: SessionLocation | null;
  /** 报告这是否是调用者的当前会话 */
  current: boolean;
}
/** 管理员列出的会话 */
export interface AdminSession extends Omit<AccountSession, "current"> {
  /** 记录身份验证凭证建立的时间 */
  auth_time: string;
}
/** 描述了一个没有凭据材料的注册通行密钥 */
export interface Passkey {
  /** 在其资源集合中识别记录 */
  id: string;
  /** 包含此资源的显示标签 */
  name: string;
  /** 记录资源创建的时间 */
  created_at: string;
}
/** 携带 JSON WebAuthn 选项或序列化后的凭据 */
export type PasskeyJSON = Record<string, JSONValue>;
/** 描述服务器返回的 WebAuthn 质询信息 */
export interface PasskeyChallenge extends ChallengeResult {
  /** 保存浏览器直接读取的 WebAuthn 选项，内部字段采用协议规定的名称 */
  public_key: PasskeyJSON;
}
/** 描述一个被授权的应用 */
export interface AccountApplication {
  /** 标识 Cerunite 应用 */
  client_id: string;
  /** 包含此资源的显示标签 */
  name: string;
  /** 将语言标签映射到翻译后的应用名称 */
  name_i18n: Record<string, string> | null;
  /** 列出请求或授予的授权作用域 */
  scopes: string[];
  /** 记录资源创建的时间 */
  created_at: string;
  /** 标识应用授权协议 */
  protocol: string;
}
/** 描述了一个未指定主体的链接平台身份 */
export interface PlatformIdentity {
  /** 在其资源集合中识别记录 */
  id: string;
  /** 选择外部小程序身份平台 */
  platform: string;
  /** 标识已与外部平台注册的应用 */
  app_id: string;
  /** 标识平台主体格式，但不暴露其值 */
  subject_kind: string;
  /** 记录资源创建的时间 */
  created_at: string;
}
/** 描述应用品牌化 */
export interface ApplicationBranding {
  /** 包含界面中显示的名称 */
  display_name: string;
  /** 将语言标签映射到已翻译的品牌名称 */
  display_name_i18n: Record<string, string> | null;
  /** 定位应用标志 */
  logo_url: string;
  /** 查找适用于深色背景的应用程序徽标变体 */
  dark_logo_url: string;
  /** 查找服务条款 */
  terms_url: string;
  /** 查找隐私政策 */
  privacy_url: string;
}
/** 在创建应用时提供设置 */
export interface ApplicationInput {
  /** 创建应用程序的加密小程序凭据，包括注册信息 */
  mini_program?: Pick<
    DirectMiniProgramInput,
    "platform" | "app_id" | "app_secret" | "private_key" | "public_key"
  >;
  /** 配置特定应用的投递路由和消息模板 */
  messaging?: ApplicationMessagingInput;
  /** 包含此资源的显示标签 */
  name: string;
  /** 选择应用身份验证类别 */
  kind: "public" | "confidential";
  /** 列出已注册的授权回调地址 */
  redirect_uris: string[];
  /** 列出注销后已注册的回邮地址 */
  post_logout_redirect_uris: string[];
  /** 报告访问是否被禁用 */
  disabled: boolean;
  /** 选择应用平台和交互模型 */
  application_type?: Application["application_type"];
  /** 将语言标签映射到翻译后的应用名称 */
  name_i18n?: Record<string, string>;
  /** 包含默认应用描述 */
  description?: string;
  /** 将语言标签映射到翻译后的应用描述 */
  description_i18n?: Record<string, string>;
  /** 配置应用外观和策略链接 */
  branding?: ApplicationBranding;
  /** 控制应用程序是否可以使用设备授权 */
  allow_device_authorization?: boolean;
  /** 控制应用程序是否可以接收支持访问权限 */
  allow_impersonation?: boolean;
  /** 查找应用浏览器注销通知端点 */
  frontchannel_logout_uri?: string;
  /** 控制浏览器注销通知是否包含会话标识符 */
  frontchannel_logout_session_required?: boolean;
  /** 查找应用服务器注销通知端点 */
  backchannel_logout_uri?: string;
  /** 控制服务器注销通知是否包含会话标识符 */
  backchannel_logout_session_required?: boolean;
  /** 指定访问令牌的有效期，以秒为单位 */
  access_token_seconds?: number;
  /** 指定身份令牌的有效期，单位为秒 */
  id_token_seconds?: number;
  /** 指定刷新令牌的有效期，单位为天数 */
  refresh_token_days?: number;
  /** 限制应用程序接受的身份验证的年龄 */
  max_session_age_seconds?: number;
  /** 控制对 PKCE 要求的允许应用例外 */
  allow_without_pkce?: boolean;
  /** 需要另一个验证因素才能进行应用认证 */
  require_mfa?: boolean;
  /** 列出应用可以请求的权限范围 */
  allowed_scopes?: string[];
}
/** 描述管理员用户的摘要信息 */
export interface AdminUser extends AccountUser {
  /** 记录最新的成功账号登录信息 */
  last_sign_in_at: string | null;
  /** 记录资源最后一次更改的时间 */
  updated_at: string;
  /** 在普通账号访问前需要更改密码 */
  must_change_password: boolean;
  /** 通过注册该账号的应用程序来识别它 */
  registration_client_id: string;
}
/** 描述一个对管理员可见的活跃账号邀请 */
export interface AdminInvitation {
  /** 标识用于撤销的邀请 */
  id: string;
  /** 包含受邀的电子邮件地址 */
  email: string;
  /** 包含为受邀账号提议的显示名称 */
  display_name: string;
  /** 标识创建邀请的管理员或机器凭据 */
  issued_by: string;
  /** 记录邀请创建的时间 */
  created_at: string;
  /** 指定邀请何时到期 */
  expires_at: string;
}
/** 为管理员用户变更提供字段 */
export interface AdminUserInput {
  /** 包含可选的账号登录名称 */
  username?: string;
  /** 包含公共自定义个人资料字段 */
  profile?: Record<string, JSONValue>;
  /** 包含账号电子邮件地址 */
  email?: string;
  /** 包含账号电话号码 */
  phone?: string;
  /** 包含界面中显示的名称 */
  display_name?: string;
  /** 查找账号头像图片 */
  avatar_url?: string;
  /** 包含管理员管理的私人账号数据 */
  custom_data?: Record<string, JSONValue>;
  /** 报告访问是否被禁用 */
  disabled?: boolean;
  /** 报告该账号是否拥有管理员权限 */
  admin?: boolean;
  /** 提供最后一次观察到的更新时间，用于并发变更检测 */
  expected_updated_at?: string;
  /** 确认管理员已验证提供的联系信息 */
  contacts_verified?: boolean;
}
/** 描述了用户的管理员个人资料及相关各项资源数量 */
export interface AdminUserDetail {
  /** 包含由此操作建立的账号资料 */
  user: AdminUser;
  /** 包含管理员管理的私人账号数据 */
  custom_data: Record<string, JSONValue>;
  /** 报告账号是否拥有密码凭据 */
  has_password: boolean;
  /** 记录临时密码访问到期的时间 */
  temporary_password_expires_at: string | null;
  /** 记录临时第二因素暂停结束的时间 */
  totp_paused_until: string | null;
  /** 列出已注册的没有私有凭据材料的通行密钥 */
  passkeys: Passkey[];
  /** 报告未使用的恢复代码数量 */
  recovery_codes_remaining: number;
  /** 统计账号的活跃登录会话数量 */
  session_count: number;
  /** 统计账号的授权应用数量 */
  app_count: number;
}
/** 描述个人访问令牌的元数据 */
export interface PersonalToken {
  /** 报告当前个人访问令牌是否可以使用 */
  usable: boolean;
  /** 在其资源集合中识别记录 */
  id: string;
  /** 包含此资源的显示标签 */
  name: string;
  /** 记录资源创建的时间 */
  created_at: string;
  /** 记录资源或权限的到期时间 */
  expires_at: string;
  /** 记录最新的凭据使用情况 */
  last_used_at: string | null;
  /** 记录最新的凭据轮换 */
  rotated_at: string | null;
  /** 权限被撤销的记录 */
  revoked_at: string | null;
}
/** 描述凭据管理元数据 */
export interface ManagementCredential {
  /** 标识用于客户端身份验证的管理凭据 */
  client_id: string;
  /** 包含此资源的显示标签 */
  name: string;
  /** 标识当前资源版本 */
  revision: number;
  /** 标识创建管理凭据的管理员 */
  created_by: string;
  /** 记录资源创建的时间 */
  created_at: string;
  /** 记录资源或权限的到期时间 */
  expires_at: string;
  /** 记录最新的凭据使用情况 */
  last_used_at: string | null;
  /** 记录最新的凭据轮换 */
  rotated_at: string | null;
  /** 权限被撤销的记录 */
  revoked_at: string | null;
}
/** 描述一个审计记录 */
export interface AuditRecord {
  /** 在其资源集合中识别记录 */
  id: number;
  /** 标识执行该操作的用户或服务 */
  actor: string;
  /** 标识受审计操作影响的资源 */
  target: string;
  /** 标识被审计的操作 */
  event: string;
  /** 记录可信客户端网络地址 */
  ip: string;
  /** 记录资源创建的时间 */
  created_at: string;
  /** 报告被审计操作是否成功 */
  outcome: string;
  /** 标识 Cerunite 应用 */
  client_id: string;
  /** 标识相关的请求或交互 */
  request_id: string;
  /** 记录客户端软件标识 */
  user_agent: string;
  /** 包含安全的结构化审计上下文 */
  details: Record<string, JSONValue>;
}
/** 描述了管理员的一个已记录审计事件 */
export interface AuditEvent {
  /** 标识被审计的操作 */
  event: string;
  /** 在界面语言中命名被审计的操作 */
  label: string;
  /** 将事件记录的对象命名为所记录资源的类型 */
  target:
    | "none"
    | "user"
    | "application"
    | "dynamic_application"
    | "connector"
    | "delivery"
    | "invitation"
    | "management_credential"
    | "platform_connection"
    | "platform_identity"
    | "request"
    | "instance";
  /** 仅对被拒绝的请求记录该事件 */
  failure_only: boolean;
}
/** 描述了审计事件目录的一个标题 */
export interface AuditEventGroup {
  /** 标识一组相关的审计事件 */
  id: string;
  /** 在界面语言中命名该组 */
  label: string;
  /** 列出该组的审计事件 */
  events: AuditEvent[];
}
/** 描述连接器可编辑的字段 */
export interface ConnectorField {
  /** 标识连接器配置字段 */
  key: string;
  /** 提供界面上显示的连接器选项名称 */
  label: string;
  /** 选择配置字段值格式 */
  type: string;
  /** 是否配置字段是必填项 */
  required: boolean;
  /** 列出允许的配置字段选项 */
  options?: string[];
  /** 标记一个设置，用于选择存储凭据的发送位置 */
  destination?: boolean;
  /** 标记要发送到目的地的凭据，在发生变化时需要重新输入 */
  transmitted?: boolean;
  /** 为新的连接器提供值 */
  default?: JSONValue;
  /** 提供最小可接受的数字 */
  minimum?: number;
  /** 提供最大公认数值 */
  maximum?: number;
}
/** 描述一个可用的连接器驱动程序 */
export interface ConnectorDriver {
  /** 选择连接器驱动程序实现 */
  kind: string;
  /** 标识连接器提供的服务能力 */
  capability: string;
  /** 提供界面上显示的连接器选项名称 */
  label: string;
  /** 描述了驱动程序的可编辑配置字段 */
  fields: ConnectorField[];
}
/** 描述没有秘密值的公共连接器设置 */
export interface Connector {
  /** 在其资源集合中识别记录 */
  id: string;
  /** 选择连接器驱动程序实现 */
  kind: string;
  /** 标识连接器提供的服务能力 */
  capability: string;
  /** 包含此资源的显示标签 */
  name: string;
  /** 包含非秘密的连接器设置 */
  configuration: Record<string, JSONValue>;
  /** 控制连接器是否可以处理请求 */
  enabled: boolean;
  /** 标识当前资源版本 */
  revision: number;
  /** 记录资源创建的时间 */
  created_at: string;
  /** 记录资源最后一次更改的时间 */
  updated_at: string;
  /** 列出已存储值的秘密字段名称 */
  configured_secrets: string[];
  /** 报告存储的无法解密且必须重新输入的凭据 */
  credentials_unavailable?: boolean;
}
/** 提供连接器设置和只读凭据 */
export interface ConnectorInput {
  /** 选择连接器驱动程序实现 */
  kind: string;
  /** 包含此资源的显示标签 */
  name: string;
  /** 控制连接器是否可以处理请求 */
  enabled: boolean;
  /** 标识当前资源版本 */
  revision: number;
  /** 包含非秘密的连接器设置 */
  configuration: Record<string, JSONValue>;
  /** 提供仅写入的连接器凭据 */
  secrets: Record<string, string>;
}
/** 描述一个连接器或平台页面，包括驱动程序和分类数量 */
export interface ConnectorCatalogue {
  /** 包含此收集操作返回的记录 */
  items: Connector[];
  /** 统计每页中匹配的连接器数量 */
  total: number;
  /** 标识返回的页面 */
  page: number;
  /** 每页最多显示的行数 */
  page_size: number;
  /** 列出可用的连接器实现 */
  drivers: ConnectorDriver[];
  /** 在类别过滤器之前，按能力统计匹配的连接器数量 */
  capability_counts: Record<string, number>;
}
/** 描述一种不包含载荷的通知投递方式 */
export interface Delivery {
  /** 在其资源集合中识别记录 */
  id: number;
  /** 标识通知投递类别 */
  kind: string;
  /** 区分验证码的实际用途和管理员测试 */
  purpose?: string;
  /** 标识通知的投递目的地 */
  endpoint_id: string | null;
  /** 标识正在通知的事件 */
  event_id: string;
  /** 统计已经进行的投递尝试次数 */
  attempts: number;
  /** 报告通知的投递状态 */
  state: string;
  /** 记录最新的接收者 HTTP 状态 */
  last_status: number;
  /** 描述最新的投递结果，不包括其载荷 */
  last_result: string;
  /** 记录下一次投递尝试何时变得可行 */
  next_attempt_at: string;
  /** 记录资源创建的时间 */
  created_at: string;
}
/** 描述了一个应用注销投递，该投递没有目标、身份或载荷 */
export interface ApplicationLogoutDelivery {
  /** 在其资源集合中识别记录 */
  id: number;
  /** 报告通知的投递状态 */
  state: string;
  /** 统计已经进行的投递尝试次数 */
  attempts: number;
  /** 描述最新的投递结果，不包括其载荷 */
  last_result: string;
  /** 记录资源最后一次更改的时间 */
  updated_at: string;
  /** 记录下一次投递尝试何时变得可行 */
  next_attempt_at: string;
}
/** 描述了一个翻译后的电子邮件模板 */
export interface MailTemplate {
  /** 包含翻译后的电子邮件主题模板 */
  subject: string;
  /** 包含翻译后的电子邮件正文模板 */
  body: string;
  /** 供支持富文本的邮件客户端显示的可选 HTML 正文 */
  html?: string;
}
/** 写入模板时，填写 HTML 即可省略纯文本正文 */
export type MailTemplateInput = Partial<MailTemplate> &
  (MailTemplate | Required<Pick<MailTemplate, "subject" | "html">>);
/** 描述了一个已批准的短信模板 */
export interface SMSTemplate {
  /** 标识已批准的短信提供方模板 */
  template_id: string;
  /** 包含批准的短信发送方签名 */
  sign_name: string;
  /** 将短信提供方的参数映射到模板值 */
  parameters: Record<string, string>;
  /** 指定位置短信提供商的参数序列 */
  parameter_order: string[] | null;
}
/** 描述可编辑的实例设置 */
export interface InstanceSettings {
  /** 标识当前资源版本 */
  revision: number;
  /** 为连接器分配用于投递的联络人用途 */
  message_routes: MessageRoutes;
  /** 为未指定发送方的投递用途分别排列邮件和短信连接器 */
  message_priority: MessagePriority;
  /** 通过 HTTPS 客户端元数据实现应用发现 */
  client_id_metadata_enabled: boolean;
  /** 启用设备授权流程 */
  device_authorization_enabled: boolean;
  /** 通过短信实现安全通知的投递 */
  security_notifications_sms: boolean;
  /** 将消息目的和语言映射到批准的短信模板 */
  sms_templates: Record<string, Record<string, SMSTemplate>>;
  /** 选择默认接口和消息语言 */
  default_locale: string;
  /** 将语言映射到翻译后的验证电子邮件模板 */
  code_mail_templates: Record<string, MailTemplate>;
  /** 将语言标签映射到已翻译的实例名称 */
  brand_name_i18n: Record<string, string> | null;
  /** 将语言标签映射到已翻译的实例标签行 */
  brand_tagline_i18n: Record<string, string> | null;
  /** 通过电子邮件实现安全通知的投递 */
  security_notifications: boolean;
  /** 规定最低密码长度 */
  min_length: number;
  /** 指定密码字符类的最小数量 */
  min_classes: number;
  /** 拒绝由重复字符组成的密码 */
  reject_repeated: boolean;
  /** 拒绝包含账号信息的密码 */
  reject_user_info: boolean;
  /** 检查提议的密码是否与漏洞服务相符 */
  breach_check: boolean;
  /** 列出密码中禁止使用的单词 */
  block_words: string[];
  /** 限制密码使用期限，在需要更换密码之前进行提醒 */
  password_max_age_days: number;
  /** 指定密码锁定失败的尝试阈值 */
  lockout_attempts: number;
  /** 指定计算失败密码尝试次数的窗口 */
  lockout_window_minutes: number;
  /** 指定密码锁定时长，单位分钟 */
  lockout_minutes: number;
  /** 在限制功能启用时，列出允许的电子邮件域名 */
  allowed_email_domains: string[];
  /** 列出被注册策略拒绝的电子邮件域名 */
  blocked_email_domains: string[];
  /** 控制新账号注册是否可用 */
  registration: boolean;
  /** 有可用验证码渠道时，决定登录页首先显示的表单 */
  login_preference: "password" | "code";
  /** 设置新生成的账号浏览器会话的时长（单位：分钟） */
  account_session_minutes: number;
  /** 设置新颁发的管理员浏览器会话的寿命（以分钟为单位） */
  admin_session_minutes: number;
  /** 限制在定时清理过程中每条语句可删除的行数 */
  retention_batch: number;
  /** 查找主要实例标志 */
  brand_logo_url: string;
  /** 查找适用于深色背景的实例徽标变体 */
  brand_logo_light_url: string;
  /** 查找浏览器标签页图标 */
  brand_favicon_url: string;
  /** 包含默认实例标语 */
  brand_tagline: string;
  /** 包含默认实例的显示名称 */
  brand_name: string;
  /** 查找服务条款 */
  terms_url: string;
  /** 查找隐私政策 */
  privacy_url: string;
}
/** 描述用户活动指标及其变化 */
export interface UserMetric {
  /** 报告该指标所代表的用户数量 */
  count: number;
  /** 报告与比较期间的变化 */
  delta: number;
}
/** 描述管理员仪表板统计信息 */
export interface AdminStatistics {
  /** 报告总账号数量 */
  users: number;
  /** 报告已注册的应用程序总数 */
  clients: number;
  /** 报告当前活跃的会话总数 */
  sessions: number;
  /** 包含选定的活动时间段及其用户指标 */
  overview: {
    /** 标识选定的报告日期 */
    date: string;
    /** 确定最早的可用报告日期 */
    min_date: string;
    /** 标识最新的可用报告日期 */
    max_date: string;
    /** 报告选定日期的新账号及对比变化 */
    new_day: UserMetric;
    /** 报告选定周的新账号及对比变化 */
    new_week: UserMetric;
    /** 每日活跃账号报告及对比变化 */
    dau: UserMetric;
    /** 每周报告活跃账号数量及对比变化 */
    wau: UserMetric;
    /** 每月报告活跃账号数量及对比变化 */
    mau: UserMetric;
    /** 包含选定期间的日常活动系列 */
    curve: {
      /** 标识选定的报告日期 */
      date: string;
      /** 报告该指标所代表的用户数量 */
      count: number;
    }[];
  };
}
/** 描述应用授权同意的交互过程 */
export interface ConsentInteraction {
  /** 为绑定的浏览器请求建议一个可编辑的登录标识符 */
  login_hint?: string;
  /** 描述了可用的联系验证投递目的 */
  message_delivery?: MessageDeliveryAvailability;
  /** 描述了请求授权同意的应用 */
  client: Pick<Application, "client_id" | "name" | "name_i18n" | "branding">;
  /** 列出请求或授予的授权作用域 */
  scopes: string[];
  /** 报告当前浏览器会话是否建立了账号 */
  authenticated: boolean;
  /** 报告在授权同意之前是否需要最近的身份验证 */
  reauthenticate: boolean;
  /** 表示是否必须核验额外的身份验证因素 */
  mfa_required: boolean;
  /** 报告该应用是否使用了发现的元数据 */
  dynamic?: boolean;
  /** 标识提供所发现应用元数据的主机 */
  metadata_host?: string;
  /** 报告交互是否属于设备授权范围 */
  device?: boolean;
  /** 携带用户输入或显示的设备码 */
  user_code?: string;
  /** 报告当前的交互或资源状态 */
  status?: string;
}
/** 通过 HTTPS 元数据发现的应用 */
export interface DynamicApplication {
  /** 在其资源集合中识别记录 */
  id: string;
  /** 标识 Cerunite 应用 */
  client_id: string;
  /** 标识发现的元数据版本 */
  version: number;
  /** 控制是否拒绝访问发现的该应用 */
  blocked: boolean;
  /** 报告存储的应用元数据是否无法使用 */
  invalid: boolean;
  /** 记录应用元数据获取的时间 */
  fetched_at: string;
  /** 记录资源或权限的到期时间 */
  expires_at: string;
  /** 包含发现的应用元数据 */
  metadata: Record<string, JSONValue>;
}
/** 描述一个有限的支持访问票据，不包含其密钥 */
export interface ImpersonationTicket {
  /** 在其资源集合中识别记录 */
  id: string;
  /** 标识接收支持访问的账号 */
  subject: string;
  /** 标识执行该操作的用户或服务 */
  actor: string;
  /** 标识 Cerunite 应用 */
  client_id: string;
  /** 列出请求或授予的授权作用域 */
  scopes: string[];
  /** 包含为管理员操作记录的说明 */
  reason: string;
  /** 记录资源创建的时间 */
  created_at: string;
  /** 记录资源或权限的到期时间 */
  expires_at: string;
  /** 记录支持访问工单的交换时间 */
  consumed_at: string | null;
  /** 权限被撤销的记录 */
  revoked_at: string | null;
  /** 通过支持访问票据创建的会话 */
  session_id: string;
  /** 记录会话到期的时间 */
  session_expires_at: string | null;
}
/** 描述浏览器密码或二次因素质询 */
export interface VerificationInput {
  /** 标识需要完成的验证质询 */
  challenge_id: string;
  /** 提供当前质询的验证代码 */
  code: string;
  /** 提供所选身份验证操作所需的密码 */
  password?: string;
  /** 包含界面中显示的名称 */
  display_name?: string;
  /** 提供基于时间的二次因素代码 */
  totp_code?: string;
}
/** 提供序列化后的通行密钥响应 */
export interface PasskeyInput {
  /** 标识需要完成的验证质询 */
  challenge_id: string;
  /** 提供序列化的 WebAuthn 响应 */
  credential: PasskeyJSON;
  /** 包含此资源的显示标签 */
  name?: string;
}
/** 描述了启用身份验证通道所服务的目的 */
export interface MessageDeliveryAvailability {
  /** 将电子邮件投递目的与其当前可用性进行映射 */
  email: Record<string, boolean>;
  /** 将短信投递目的映射到当前的可用状态 */
  sms: Record<string, boolean>;
}
/** 按投递的优先顺序列出各渠道的连接器 */
export interface MessagePriority {
  /** 邮件发送方按优先顺序排列 */
  email: string[];
  /** 短信发送方按优先顺序排列 */
  sms: string[];
}
/** 为投递目的分配电子邮件和短信连接器 */
export interface MessageRoutes {
  /** 将电子邮件投递目的与连接器标识符进行映射 */
  email: Record<string, string>;
  /** 将短信投递目的映射到连接器标识符 */
  sms: Record<string, string>;
}
/** 配置特定应用的投递和翻译后的消息内容 */
export interface ApplicationMessaging {
  /** 为电子邮件和短信连接器分配应用投递用途 */
  routes: MessageRoutes;
  /** 将语言映射到翻译后的验证电子邮件模板 */
  code_mail_templates: Record<string, MailTemplate> | null;
  /** 将消息目的和语言映射到批准的短信模板 */
  sms_templates: Record<string, Record<string, SMSTemplate>> | null;
}

/** 创建和更新应用时共用的投递设置 */
export type ApplicationMessagingInput = Omit<ApplicationMessaging, "code_mail_templates"> & {
  /** 接受同时或分别提供两种正文的邮件模板 */
  code_mail_templates: Record<string, MailTemplateInput> | null;
};

/** 仅提供应用设置，同时保留省略的字段 */
export type ApplicationUpdateInput = Partial<Omit<ApplicationInput, "mini_program">> & {
  /** 将更新内容绑定到调用者读取的应用配置中 */
  expected_revision?: number;
};

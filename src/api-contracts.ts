import type {
  JSONValue,
  MutationResult,
  QueuedResult,
  AccountSession,
  AdminSession,
  Passkey,
  PasskeyChallenge,
  AccountApplication,
  PlatformIdentity,
  ApplicationInput,
  ApplicationUpdateInput,
  AdminUser,
  AdminInvitation,
  AdminUserInput,
  AdminUserDetail,
  PersonalToken,
  ManagementCredential,
  AuditRecord,
  AuditEventGroup,
  ConnectorCatalogue,
  ConnectorInput,
  Connector,
  Delivery,
  ApplicationLogoutDelivery,
  InstanceSettings,
  MailTemplateInput,
  AdminStatistics,
  ConsentInteraction,
  DynamicApplication,
  ImpersonationTicket,
  VerificationInput,
  PasskeyInput,
  PublicConfig,
  SessionResult,
  LoginResult,
  LinkCompletionResult,
  ChallengeResult,
  ContactChallengeResult,
  ReauthenticationCodeInput,
  ReauthenticationInput,
  ReauthenticationResult,
  LogoutResult,
  AccountUser,
  AccountDeletionRequest,
  MiniProgramConnection,
  MiniProgramConnectionPage,
  Application,
  ApplicationSummary,
  Page,
  DirectMiniProgramInput,
  CaptchaProof,
} from "./api-models.js";
import type { ApiOperation, OperationParameters } from "./api-operations.js";

/** 将每个已注册的浏览器操作映射到其 JSON 数据或下载内容 */
export interface ApiResponses {
  /** 返回用于公共品牌和身份验证设置的数据 */
  getPublicConfig: PublicConfig;
  /** 返回当前账号浏览器会话的数据 */
  getAuthSession: SessionResult;
  /** 返回用于声明设备授权交互的数据 */
  postDeviceClaim: {
    /** 标识相关的请求或交互 */
    request_id: string;
  };
  /** 返回设备授权同意相关的数据 */
  getDeviceInteractionById: ConsentInteraction;
  /** 返回与设备授权同意相关的数据 */
  postDeviceInteractionById: {
    /** 报告当前的交互或资源状态 */
    status: string;
  };
  /** 返回用于开始联系验证的数据 */
  postAuthCode: ChallengeResult;
  /** 返回用于账号注册的验证过的联系信息数据 */
  postAuthRegister: LoginResult;
  /** 返回密码登录的数据 */
  postAuthLogin: LoginResult;
  /** 返回用于请求身份验证电子邮件链接的数据 */
  postAuthLink: MutationResult;
  /** 返回数据以检查认证电子邮件链接 */
  postAuthLinkInspect: {
    /** 选择与凭证相关的身份验证操作 */
    purpose: string;
    /** 包含账号电子邮件地址 */
    email: string;
    /** 记录资源或权限的到期时间 */
    expires_at: string;
    /** 标识相关的请求或交互 */
    request_id: string;
  };
  /** 返回数据以完成身份验证电子邮件链接 */
  postAuthLinkComplete: LinkCompletionResult;
  /** 在登录过程中，返回所需密码更改的数据 */
  postAuthPasswordComplete: LoginResult;
  /** 返回带有联系人验证码的登录数据 */
  postAuthCodeLogin: LoginResult;
  /** 在登录过程中返回用于二次验证的数据 */
  postAuthMfa: LoginResult;
  /** 返回带有验证后的联系码，用于密码恢复的数据 */
  postAuthReset: MutationResult;
  /** 返回用于启动通行密钥登录的数据 */
  postAuthPasskeyBegin: PasskeyChallenge;
  /** 返回数据以完成通行密钥登录 */
  postAuthPasskeyFinish: LoginResult;
  /** 返回数据以终止当前账号浏览器会话 */
  postAuthLogout: LogoutResult;
  /** 返回账号最近一次认证的数据，用于执行相关操作 */
  postAuthReauth: ReauthenticationResult;
  /** 返回数据以向没有密码的账号发送确认码 */
  postAuthReauthCode: ContactChallengeResult;
  /** 返回账号个人访问令牌的元数据页面 */
  getAccountPersonalTokens: Page<PersonalToken>;
  /** 返回数据以创建个人访问令牌 */
  postAccountPersonalTokens: {
    /** 包含新颁发的个人访问密钥 */
    token: string;
    /** 包含已颁发的凭据元数据，不包括其密钥 */
    credential: PersonalToken;
  };
  /** 返回个人访问令牌轮换所需的数据 */
  postAccountPersonalTokensByIdRotate: {
    /** 包含替换的个人访问密钥 */
    token: string;
    /** 包含已颁发的凭据元数据，不包括其密钥 */
    credential: PersonalToken;
  };
  /** 返回个人访问令牌的撤销数据 */
  deleteAccountPersonalTokensById: MutationResult;
  /** 返回账号资料更新的数据 */
  patchAccountProfile: {
    /** 包含由此操作建立的账号资料 */
    user: AccountUser;
    /** 报告是否需要对个人资料进行更改以进行重新登录 */
    login_required: boolean;
  };
  /** 返回账号头像上传的数据 */
  postAccountAvatar: {
    /** 查找账号头像图片 */
    avatar_url: string;
    /** 记录资源最后一次更改的时间 */
    updated_at: string;
  };
  /** 返回数据以移除账号头像 */
  deleteAccountAvatar: MutationResult;
  /** 返回账号密码更改的数据 */
  postAccountPassword: MutationResult;
  /** 返回数据以替换账号恢复代码 */
  postAccountRecoveryCodes: {
    /** 包含新发放的一次性恢复码 */
    recovery_codes: string[];
  };
  /** 返回当前账号删除请求的数据 */
  getAccountDeletionRequest: {
    /** 包含可供调用者查看的账号删除请求 */
    request: AccountDeletionRequest | null;
  };
  /** 返回数据以创建账号删除请求 */
  postAccountDeletionRequest: {
    /** 包含可供调用者查看的账号删除请求 */
    request: AccountDeletionRequest;
  };
  /** 返回账号删除请求的数据 */
  postAccountDeletionRequestByIdWithdraw: MutationResult;
  /** 返回已登录账号当前活跃的会话信息 */
  getAccountSessions: Page<AccountSession>;
  /** 返回数据以终止账号会话 */
  deleteAccountSessionsById: LogoutResult & {
    /** 该请求是否结束了已认证的浏览器会话 */
    current_session_ended: boolean;
  };
  /** 返回数据以终止所有账号会话 */
  postAccountLogoutAll: LogoutResult;
  /** 返回新账号联系信息的验证数据 */
  postAccountContactCode: ChallengeResult;
  /** 返回数据以完成账号联系人的更改 */
  postAccountContact: MutationResult;
  /** 返回数据以启动第二因素注册使用 */
  postAccountTotpBegin: {
    /** 包含新的基于时间的第二因素注册密钥 */
    secret: string;
    /** 包含认证器注册地址 */
    uri: string;
  };
  /** 返回数据以确认第二因素注册 */
  postAccountTotpConfirm: {
    /** 包含新发放的一次性恢复码 */
    recovery_codes: string[];
    /** 携带用于受保护操作的浏览器令牌 */
    csrf_token: string;
    /** 包含由此操作建立的账号资料 */
    user: AccountUser;
  };
  /** 返回数据以移除账号的第二个因素 */
  postAccountTotpDisable: MutationResult;
  /** 返回账号通行密钥列表的数据 */
  getAccountPasskeys: {
    /** 列出已注册的没有私有凭据材料的通行密钥 */
    passkeys: Passkey[];
  };
  /** 返回用于启动账号通行密钥注册的数据 */
  postAccountPasskeysBegin: PasskeyChallenge;
  /** 返回数据以完成账号通行密钥注册 */
  postAccountPasskeysFinish: MutationResult;
  /** 返回用于移除账号通行密钥的数据 */
  deleteAccountPasskeysById: MutationResult;
  /** 返回账号关联的多个平台身份信息 */
  getAccountIdentities: Page<PlatformIdentity>;
  /** 返回数据以解除账号平台身份关联 */
  deleteAccountIdentitiesById: MutationResult;
  /** 返回账号应用授权的详细信息页面 */
  getAccountApps: Page<AccountApplication>;
  /** 返回应用授权撤销的数据 */
  deleteAccountAppsById: MutationResult;
  /** 返回浏览器应用授权同意相关的数据 */
  getOidcInteractionById: ConsentInteraction;
  /** 返回浏览器应用授权同意的数据 */
  postOidcInteractionById: {
    /** 查找已验证的授权回调以继续操作 */
    redirect_uri: string;
  };
  /** 返回当前管理员浏览器会话的数据 */
  getAdminAuthSession: SessionResult;
  /** 返回数据以启动管理员会话提升 */
  postAdminAuthElevate: LoginResult;
  /** 返回管理员提升的二次验证数据 */
  postAdminAuthTotp: LoginResult;
  /** 返回数据以进行通行密钥验证，用于管理员提升操作 */
  postAdminAuthPasskeyBegin: PasskeyChallenge;
  /** 返回数据以完成管理员的权限提升所需的通行密钥验证 */
  postAdminAuthPasskeyFinish: LoginResult;
  /** 返回数据以终止管理员浏览器的会话 */
  postAdminAuthLogout: LogoutResult;
  /** 返回最近一次管理员操作时的身份验证数据 */
  postAdminAuthReauth: ReauthenticationResult;
  /** 返回数据以向管理员发送确认码，无需密码 */
  postAdminAuthReauthCode: ContactChallengeResult;
  /** 返回管理凭据列表的数据 */
  getAdminManagementCredentials: Page<ManagementCredential>;
  /** 返回用于创建管理凭据的数据 */
  postAdminManagementCredentials: {
    /** 包含已颁发的凭据元数据，不包括其密钥 */
    credential: ManagementCredential;
    /** 包含新颁发的客户端身份验证密钥 */
    client_secret: string;
  };
  /** 返回用于管理凭据轮换的数据 */
  postAdminManagementCredentialsByIdRotate: {
    /** 包含已颁发的凭据元数据，不包括其密钥 */
    credential: ManagementCredential;
    /** 包含新颁发的客户端身份验证密钥 */
    client_secret: string;
  };
  /** 返回用于撤销管理凭据的数据 */
  deleteAdminManagementCredentialsById: MutationResult;
  /** 返回管理员控制面板统计数据的数据 */
  getAdminStats: AdminStatistics;
  /** 返回包含提供方可用性的平台连接页面 */
  getAdminMiniPrograms: MiniProgramConnectionPage;
  /** 返回数据以创建委托平台连接 */
  postAdminMiniPrograms: MiniProgramConnection;
  /** 返回用于启动委托平台授权的数据 */
  postAdminMiniProgramsByIdAuthorize: {
    /** 定位平台授权启动流程 */
    authorization_url: string;
    /** 记录资源或权限的到期时间 */
    expires_at: string;
  };
  /** 返回数据以激活平台连接 */
  postAdminMiniProgramsByIdActivate: MutationResult;
  /** 返回用于撤销平台连接的数据 */
  postAdminMiniProgramsByIdDisconnect: MutationResult;
  /** 返回数据以移除平台连接 */
  deleteAdminMiniProgramsById: MutationResult;
  /** 返回与令牌签名密钥元数据相关的数据 */
  getAdminSigningKeys: {
    /** 标识当前的签名密钥 */
    active_kid: string;
    /** 列出令牌验证密钥元数据 */
    keys: {
      /** 标识令牌验证密钥 */
      kid: string;
      /** 报告密钥当前是否用于签名 */
      active: boolean;
      /** 标识令牌签名算法 */
      algorithm: string;
    }[];
  };
  /** 返回数据以重新加载令牌签名密钥 */
  postAdminSigningKeysReload: {
    /** 标识当前的签名密钥 */
    active_kid: string;
    /** 列出令牌验证密钥元数据 */
    keys: {
      /** 标识令牌验证密钥 */
      kid: string;
      /** 报告密钥当前是否用于签名 */
      active: boolean;
      /** 标识令牌签名算法 */
      algorithm: string;
    }[];
  };
  /** 返回账号邀请的投递数据 */
  postAdminInvitations: QueuedResult;
  /** 返回活跃账号邀请的页面 */
  getAdminInvitations: Page<AdminInvitation>;
  /** 确认撤销了一个活跃的账号邀请 */
  deleteAdminInvitationsById: MutationResult;
  /** 返回账号密码重置链接的数据以供投递 */
  postAdminUsersByUidPasswordLink: QueuedResult;
  /** 返回平台连接器目录的数据 */
  getAdminPlatforms: ConnectorCatalogue;
  /** 返回数据以创建平台连接器 */
  postAdminPlatforms: Connector;
  /** 返回平台连接器更新所需的数据 */
  patchAdminPlatformsById: Connector;
  /** 返回数据以移除平台连接器 */
  deleteAdminPlatformsById: MutationResult;
  /** 返回服务连接器目录的数据 */
  getAdminConnectors: ConnectorCatalogue;
  /** 返回数据以创建服务连接器 */
  postAdminConnectors: Connector;
  /** 返回服务连接器更新所需的数据 */
  patchAdminConnectorsById: Connector;
  /** 返回数据以移除服务连接器 */
  deleteAdminConnectorsById: MutationResult;
  /** 返回服务连接器测试投递的数据 */
  postAdminConnectorsByIdTest: QueuedResult;
  /** 返回用于通知投递页面的数据 */
  getAdminDeliveries: Page<Delivery>;
  /** 返回数据以重试通知投递 */
  postAdminDeliveriesByIdRetry: QueuedResult;
  /** 返回电子邮件通知测试投递的数据 */
  postAdminNotificationsTest: QueuedResult;
  /** 返回短信通知测试投递的数据 */
  postAdminNotificationsSmsTest: QueuedResult;
  /** 返回可编辑实例设置的数据 */
  getAdminSettings: InstanceSettings;
  /** 返回已发现的应用列表的数据 */
  getAdminDynamicClients: Page<DynamicApplication>;
  /** 返回已发现的应用访问更新的数据 */
  patchAdminDynamicClientsById: MutationResult;
  /** 返回删除过期未使用的动态应用的结果 */
  deleteAdminDynamicClientsById: MutationResult;
  /** 返回实例设置更新所需的数据 */
  patchAdminSettings: InstanceSettings;
  /** 返回数据以解除标识符的身份验证锁定 */
  postAdminSecurityUnlock: MutationResult;
  /** 返回账号锁定状态的数据 */
  getAdminUsersByUidLockout: {
    /** 提供账号电子邮件地址或电话号码 */
    identifier: string;
    /** 报告该标识符的身份验证是否已被锁定 */
    locked: boolean;
    /** 报告剩余的锁定持续时间（以秒为单位） */
    remaining_seconds: number;
  }[];
  /** 返回管理员账号页面的数据 */
  getAdminUsers: Page<AdminUser>;
  /** 返回账号删除审核页面的数据 */
  getAdminDeletionRequests: Page<
    AccountDeletionRequest & {
      /** 包含界面中显示的名称 */
      display_name: string;
      /** 报告删除请求是否仍有一个拥有者账号 */
      user_exists: boolean;
    }
  >;
  /** 返回数据以审查账号删除请求 */
  postAdminUsersByUidDeletionRequestsByIdReview: MutationResult;
  /** 返回数据，用于管理员创建账号 */
  postAdminUsers: {
    /** 包含由此操作建立的账号资料 */
    user: AdminUser;
    /** 包含新颁发的账号密码 */
    initial_password: string;
  };
  /** 返回完整管理员账号视图的数据 */
  getAdminUsersByUid: AdminUserDetail;
  /** 返回属于该账号的活跃会话列表 */
  getAdminUsersByUidSessions: Page<AdminSession>;
  /** 返回属于该账号的应用授权信息页面 */
  getAdminUsersByUidApps: Page<AccountApplication>;
  /** 返回与该账号相关的平台身份链接页面 */
  getAdminUsersByUidIdentities: Page<PlatformIdentity>;
  /** 返回管理员账号头像上传的数据 */
  postAdminUsersByUidAvatar: {
    /** 查找账号头像图片 */
    avatar_url: string;
    /** 记录资源最后一次更改的时间 */
    updated_at: string;
  };
  /** 返回数据，用于管理员删除账号头像的操作 */
  deleteAdminUsersByUidAvatar: MutationResult & {
    /** 记录资源最后一次更改的时间 */
    updated_at: string;
  };
  /** 返回所选账号审计页面的数据 */
  getAdminUsersByUidAudit: Page<AuditRecord>;
  /** 返回选定账号的记录支持访问页面 */
  getAdminUsersByUidImpersonations: Page<ImpersonationTicket>;
  /** 返回数据以创建支持访问票据 */
  postAdminUsersByUidImpersonations: {
    /** 描述新发布的支持访问票据 */
    impersonation: ImpersonationTicket;
    /** 包含一次性支持访问交换凭据 */
    subject_token: string;
    /** 标识支持访问凭据格式 */
    subject_token_type: string;
    /** 报告凭据的寿命（以秒为单位） */
    expires_in: number;
  };
  /** 返回支持访问撤销的数据 */
  deleteAdminUsersByUidImpersonationsById: {
    /** 是否支持权限被撤销 */
    revoked: boolean;
  };
  /** 管理员用于删除账号的数据返回 */
  deleteAdminUsersByUid: MutationResult;
  /** 返回数据以创建临时密码访问权限 */
  postAdminUsersByUidTemporaryPassword: {
    /** 记录资源或权限的到期时间 */
    expires_at: string | null;
  };
  /** 返回数据以移除临时密码访问权限 */
  deleteAdminUsersByUidTemporaryPassword: {
    /** 记录资源或权限的到期时间 */
    expires_at: string | null;
  };
  /** 返回临时第二因素暂停的数据 */
  postAdminUsersByUidTotpPause: {
    /** 记录资源或权限的到期时间 */
    expires_at: string | null;
  };
  /** 返回数据以结束临时的第二因素暂停 */
  deleteAdminUsersByUidTotpPause: {
    /** 记录资源或权限的到期时间 */
    expires_at: string | null;
  };
  /** 返回数据，用于管理员更换账号密码 */
  postAdminUsersByUidPassword: {
    /** 包含新颁发的账号密码 */
    initial_password: string;
  };
  /** 返回数据，用于管理员终止账号会话 */
  postAdminUsersByUidLogoutAll: MutationResult;
  /** 返回数据以允许管理员解除平台身份关联 */
  deleteAdminUsersByUidIdentitiesById: MutationResult;
  /** 返回数据以允许管理员终止一个会话 */
  deleteAdminUsersByUidSessionsById: MutationResult;
  /** 返回数据以用于管理员撤销应用的授权 */
  deleteAdminUsersByUidAppsById: MutationResult;
  /** 返回数据以移除账号身份验证因素 */
  deleteAdminUsersByUidFactorsByKind: MutationResult;
  /** 返回数据以移除一个账号验证因素凭据 */
  deleteAdminUsersByUidFactorsByKindById: MutationResult;
  /** 返回管理员账号更新所需的数据 */
  patchAdminUsersByUid: AdminUser;
  /** 返回已注册的应用程序摘要页面 */
  getAdminClients: Page<ApplicationSummary>;
  /** 返回属于该应用的平台连接列表页面 */
  getAdminClientsByIdMiniPrograms: MiniProgramConnectionPage;
  /** 返回属于该小程序凭据绑定的数据 */
  postAdminClientsByIdMiniProgramsDirect: MiniProgramConnection;
  /** 返回已注册应用的相关数据信息 */
  getAdminClientsById: Application;
  /** 返回一份隐去内容的注销通知投递结果页面 */
  getAdminClientsByIdLogoutDeliveries: Page<ApplicationLogoutDelivery>;
  /** 返回应用注册的数据 */
  postAdminClients: Application & {
    /** 包含新颁发的客户端身份验证密钥 */
    client_secret?: string;
  };
  /** 返回已注册应用的数据更新信息 */
  patchAdminClientsById: Application;
  /** 返回应用程序身份验证密钥轮换的数据 */
  postAdminClientsByIdRotateSecret: {
    /** 包含新颁发的客户端身份验证密钥 */
    client_secret: string;
  };
  /** 返回数据以移除已注册的应用 */
  deleteAdminClientsById: MutationResult;
  /** 返回实例审计页面的数据 */
  getAdminAudit: Page<AuditRecord>;
  /** 返回记录审计事件的数据目录 */
  getAdminAuditEvents: {
    /** 列出按标题分类的已记录审计事件 */
    groups: AuditEventGroup[];
  };
  /** 返回实例审计下载的数据 */
  getAdminAuditExport: Blob;
  /** 返回所选审计记录的数据 */
  getAdminAuditById: AuditRecord;
}
/** 将需要请求体的操作映射到相应的载荷中 */
export interface ApiBodies {
  /** 为电子邮件通知测试投递提供载荷内容 */
  postAdminNotificationsTest: {
    /** 选择用于测试投递的连接器 */
    connector_id?: string;
  };
  /** 为短信通知测试投递提供载荷内容 */
  postAdminNotificationsSmsTest: {
    /** 选择用于测试投递的连接器 */
    connector_id?: string;
  };
  /** 提供声明设备授权交互的载荷 */
  postDeviceClaim: {
    /** 携带用户输入或显示的设备码 */
    user_code: string;
  };
  /** 为设备授权同意提供载荷信息 */
  postDeviceInteractionById: {
    /** 记录用户的授权同意决策 */
    accept: boolean;
  };
  /** 为浏览器应用的授权同意决策提供载荷 */
  postOidcInteractionById: {
    /** 记录用户的授权同意决策 */
    accept: boolean;
  };
  /** 提供启动联系验证的载荷 */
  postAuthCode: {
    /** 提供账号电子邮件地址或电话号码 */
    identifier: string;
    /** 选择与凭证相关的身份验证操作 */
    purpose: "register" | "login" | "reset";
    /** 提供代码投递的人类验证凭证 */
    captcha?: CaptchaProof;
    /** 标识相关的请求或交互 */
    request_id?: string;
  };
  /** 为账号注册提供包含已验证联系信息的载荷 */
  postAuthRegister: VerificationInput & {
    /** 提供所选身份验证操作所需的密码 */
    password: string;
  };
  /** 提供带有联系人验证码的登录载荷 */
  postAuthCodeLogin: VerificationInput;
  /** 在登录过程中提供用于二次验证的载荷信息 */
  postAuthMfa: VerificationInput;
  /** 提供经过验证的联系人代码，用于密码恢复载荷 */
  postAuthReset: VerificationInput & {
    /** 提供所选身份验证操作所需的密码 */
    password: string;
  };
  /** 提供载荷以完成账号联系信息的更改 */
  postAccountContact: VerificationInput;
  /** 提供密码登录的载荷信息 */
  postAuthLogin: {
    /** 提供账号电子邮件地址或电话号码 */
    identifier: string;
    /** 提供所选身份验证操作所需的密码 */
    password: string;
    /** 提供用于密码登录的人工验证凭证 */
    captcha?: CaptchaProof;
    /** 标识相关的请求或交互 */
    request_id?: string;
  };
  /** 提供请求身份验证电子邮件链接的载荷信息 */
  postAuthLink: {
    /** 包含账号电子邮件地址 */
    email: string;
    /** 选择与凭证相关的身份验证操作 */
    purpose: "login" | "reset";
    /** 标识相关的请求或交互 */
    request_id?: string;
    /** 提供电子邮件链接投递的人类验证凭证 */
    captcha?: CaptchaProof;
  };
  /** 提供用于检查身份验证电子邮件链接的载荷 */
  postAuthLinkInspect: {
    /** 提供身份验证电子邮件链接的密钥以供检查 */
    token: string;
  };
  /** 提供载荷以完成身份验证电子邮件链接 */
  postAuthLinkComplete: {
    /** 提供用于消费的身份验证电子邮件链接密钥 */
    token: string;
    /** 提供所选身份验证操作所需的密码 */
    password?: string;
    /** 提供完成电子邮件链接所需的第二因素代码 */
    mfa_code?: string;
  };
  /** 在登录过程中提供所需的密码更改载荷 */
  postAuthPasswordComplete: {
    /** 标识需要完成的验证质询 */
    challenge_id: string;
    /** 提供所选身份验证操作所需的密码 */
    password: string;
  };
  /** 提供载荷以完成通行密钥登录 */
  postAuthPasskeyFinish: PasskeyInput;
  /** 为管理员提升提供载荷以完成通行密钥验证 */
  postAdminAuthPasskeyFinish: PasskeyInput;
  /** 提供载荷以完成账号通行密钥注册 */
  postAccountPasskeysFinish: PasskeyInput;
  /** 为账号操作提供最近的身份验证载荷 */
  postAuthReauth: ReauthenticationInput;
  /** 为向没有密码的账号发送确认码提供载荷 */
  postAuthReauthCode: ReauthenticationCodeInput;
  /** 为管理员操作提供最近的身份验证载荷 */
  postAdminAuthReauth: ReauthenticationInput;
  /** 为向管理员发送确认码提供载荷，无需密码 */
  postAdminAuthReauthCode: ReauthenticationCodeInput;
  /** 提供载荷以创建个人访问令牌 */
  postAccountPersonalTokens: {
    /** 包含此资源的显示标签 */
    name: string;
    /** 指定请求的凭据生命周期（以天为单位） */
    expires_in_days: number;
  };
  /** 提供载荷以创建管理凭据 */
  postAdminManagementCredentials: {
    /** 包含此资源的显示标签 */
    name: string;
    /** 指定请求的凭据生命周期（以天为单位） */
    expires_in_days: number;
  };
  /** 为账号资料更新提供载荷内容 */
  patchAccountProfile: {
    /** 选择调用者编辑的个人资料版本 */
    expected_updated_at?: string;
    /** 包含界面中显示的名称 */
    display_name?: string;
    /** 查找账号头像图片 */
    avatar_url?: string;
    /** 包含可选的账号登录名称 */
    username?: string;
    /** 包含公共自定义个人资料字段 */
    profile?: Record<string, JSONValue>;
  };
  /** 为账号头像上传提供载荷信息 */
  postAccountAvatar: Blob;
  /** 为管理员账号头像上传提供载荷信息 */
  postAdminUsersByUidAvatar: Blob;
  /** 为账号密码更改提供载荷信息 */
  postAccountPassword: {
    /** 提供当前密码，当账号没有密码时省略 */
    current_password?: string;
    /** 提供所选身份验证操作所需的密码 */
    password: string;
  };
  /** 提供载荷以替换账号恢复代码 */
  postAccountRecoveryCodes: {
    /** 提供当前质询的验证代码 */
    code: string;
  };
  /** 提供用于确认二次因素登入的载荷信息 */
  postAccountTotpConfirm: {
    /** 提供当前质询的验证代码 */
    code: string;
  };
  /** 提供载荷以移除账号的第二个验证因素 */
  postAccountTotpDisable: {
    /** 提供当前质询的验证代码 */
    code: string;
  };
  /** 为管理员提升的二次验证提供载荷 */
  postAdminAuthTotp: {
    /** 提供当前质询的验证代码 */
    code: string;
  };
  /** 提供载荷以创建账号删除请求 */
  postAccountDeletionRequest: {
    /** 确认用于破坏性操作的公共账号标识符 */
    confirm_uid: string;
  };
  /** 管理员提供账号删除的载荷信息 */
  deleteAdminUsersByUid: {
    /** 确认用于破坏性操作的公共账号标识符 */
    confirm_uid: string;
  };
  /** 提供新账号联系信息的验证载荷 */
  postAccountContactCode: {
    /** 提供账号电子邮件地址或电话号码 */
    identifier: string;
  };
  /** 提供清除标识符身份验证锁定的载荷 */
  postAdminSecurityUnlock: {
    /** 提供账号电子邮件地址或电话号码 */
    identifier: string;
  };
  /** 提供载荷以创建委托平台连接 */
  postAdminMiniPrograms: {
    /** 选择外部小程序身份平台 */
    platform: "wechat" | "alipay";
    /** 标识已与外部平台注册的应用 */
    app_id: string;
    /** 标识 Cerunite 应用 */
    client_id: string;
    /** 包含此资源的显示标签 */
    name: string;
  };
  /** 提供激活平台连接的载荷 */
  postAdminMiniProgramsByIdActivate: {
    /** 标识已与外部平台注册的应用 */
    app_id: string;
    /** 标识当前连接权限版本 */
    authority_epoch: number;
  };
  /** 提供账号邀请的载荷信息以进行投递 */
  postAdminInvitations: {
    /** 包含账号电子邮件地址 */
    email: string;
    /** 包含界面中显示的名称 */
    display_name?: string;
  };
  /** 提供载荷以创建平台连接器 */
  postAdminPlatforms: ConnectorInput;
  /** 为平台连接器更新提供载荷信息 */
  patchAdminPlatformsById: ConnectorInput;
  /** 提供载荷以创建服务连接器 */
  postAdminConnectors: ConnectorInput;
  /** 为服务连接器更新提供载荷 */
  patchAdminConnectorsById: ConnectorInput;
  /** 提供平台连接器的载荷信息 */
  deleteAdminPlatformsById: {
    /** 标识当前资源版本 */
    revision: number;
  };
  /** 提供服务连接器的载荷以进行移除 */
  deleteAdminConnectorsById: {
    /** 标识当前资源版本 */
    revision: number;
  };
  /** 提供删除过期未使用的动态应用所需的版本 */
  deleteAdminDynamicClientsById: {
    /** 标识最后观察到的元数据版本 */
    version: number;
  };
  /** 为发现的应用访问更新提供载荷内容 */
  patchAdminDynamicClientsById: {
    /** 标识发现的元数据版本 */
    version: number;
    /** 控制是否拒绝访问发现的该应用 */
    blocked: boolean;
  };
  /** 为实例设置更新提供载荷信息 */
  patchAdminSettings: Partial<Omit<InstanceSettings, "revision" | "code_mail_templates">> & {
    /** 保存仅含 HTML 或带自定义纯文本的邮件模板 */
    code_mail_templates?: Record<string, MailTemplateInput>;
    /** 提供最后一次观察到的设置修订，用于并发变更检测 */
    expected_revision: number;
  };
  /** 为账号删除请求的载荷提供审核内容 */
  postAdminUsersByUidDeletionRequestsByIdReview: {
    /** 选择删除请求的批准或拒绝 */
    decision: "approve" | "reject";
    /** 包含为管理员操作记录的说明 */
    reason?: string;
    /** 确认用于破坏性操作的公共账号标识符 */
    confirm_uid?: string;
  };
  /** 为管理员创建账号提供载荷信息 */
  postAdminUsers: AdminUserInput;
  /** 为管理员账号更新提供载荷信息 */
  patchAdminUsersByUid: AdminUserInput;
  /** 提供载荷以创建支持访问票证 */
  postAdminUsersByUidImpersonations: {
    /** 标识 Cerunite 应用 */
    client_id: string;
    /** 列出请求或授予的授权作用域 */
    scopes: string[];
    /** 将支持访问票据与客户端 PKCE 验证器绑定 */
    code_challenge: string;
    /** 包含为管理员操作记录的说明 */
    reason: string;
  };
  /** 提供载荷以创建临时密码访问权限 */
  postAdminUsersByUidTemporaryPassword: {
    /** 提供所选身份验证操作所需的密码 */
    password: string;
    /** 指定临时访问或暂停的持续时间，单位为分钟 */
    duration_minutes: number;
  };
  /** 为临时第二因素暂停提供载荷 */
  postAdminUsersByUidTotpPause: {
    /** 指定临时访问或暂停的持续时间，单位为分钟 */
    duration_minutes: number;
  };
  /** 为拥有的小程序凭据绑定提供载荷 */
  postAdminClientsByIdMiniProgramsDirect: DirectMiniProgramInput;
  /** 为应用注册提供载荷信息 */
  postAdminClients: ApplicationInput;
  /** 为已注册的应用更新提供载荷信息 */
  patchAdminClientsById: ApplicationUpdateInput;
}
/** 选择一页结果 */
interface PageQuery {
  /** 标识请求的页码 */
  page?: number | undefined;
}
/** 为两个小程序连接目录共享的过滤器提供内容 */
type MiniProgramConnectionQuery = PageQuery & {
  /** 提供最多 200 个字符的字面搜索词 */
  q?: string | undefined;
  /** 选择按注册时间或显示名称进行排序 */
  sort?: "newest" | "oldest" | "name_ascending" | "name_descending" | undefined;
  /** 选择页面大小为 25、50 或 100 个连接 */
  page_size?: number | undefined;
  /** 根据外部身份平台过滤连接 */
  platform?: "wechat" | "alipay" | undefined;
};
/** 提供服务连接器与委托平台提供方共有的过滤器 */
type ConnectorDirectoryQuery = PageQuery & {
  /** 提供连接器名称或标识符的搜索功能 */
  q?: string | undefined;
  /** 选择连接器页面的注册或名称顺序 */
  sort?: "newest" | "oldest" | "name_ascending" | "name_descending" | undefined;
  /** 选择页面大小为 25、50 或 100 个连接器 */
  page_size?: number | undefined;
  /** 根据能力筛选连接器行 */
  capability?: string | undefined;
  /** 根据活跃状态过滤连接器行 */
  enabled?: boolean | undefined;
  /** 选择最多 100 个由逗号分隔的精确连接器标识符 */
  ids?: string | undefined;
};
/** 提供审计列表和导出共享的过滤器 */
interface AuditFilters {
  /** 根据操作标识符过滤审计记录 */
  event?: string | undefined;
  /** 通过执行账号或受影响的资源过滤审计记录 */
  user?: string | undefined;
  /** 通过关联的应用来过滤记录 */
  client_id?: string | undefined;
  /** 根据行动结果筛选审计记录 */
  outcome?: string | undefined;
  /** 设置查询中包含的最早时间戳 */
  from?: string | undefined;
  /** 设置查询中包含的最新时间戳 */
  to?: string | undefined;
}
/** 提供管理员头像更改所需的版本 */
interface AvatarRevision {
  /** 提供最后一次观察到的更新时间，用于并发变更检测 */
  expected_updated_at: string;
}
/** 为接受这些字段的每个操作提供支持的 URL 查询字段 */
export interface ApiQueries {
  /** 选择个人访问凭据的元数据页面 */
  getAccountPersonalTokens: PageQuery;
  /** 选择活跃账号会话的页面 */
  getAccountSessions: PageQuery;
  /** 选择一组链接的平台身份页面 */
  getAccountIdentities: PageQuery;
  /** 选择账号应用授权页面 */
  getAccountApps: PageQuery;
  /** 过滤实例服务连接器中的一页 */
  getAdminConnectors: ConnectorDirectoryQuery & {
    /** 选择目录中显示的能力组 */
    category?: "all" | "messaging" | "security" | "storage" | "events" | undefined;
  };
  /** 过滤实例的委托平台提供方中的一页 */
  getAdminPlatforms: ConnectorDirectoryQuery;
  /** 选择活跃账号邀请的页面 */
  getAdminInvitations: PageQuery;
  /** 选择账号统计的报表日 */
  getAdminStats: {
    /** 标识选定的报告日期 */
    date?: string | undefined;
  };
  /** 过滤账号目录中的一页内容 */
  getAdminUsers: PageQuery & {
    /** 提供资源搜索文本 */
    q?: string | undefined;
    /** 过滤掉处于禁用状态的账号 */
    disabled?: boolean | undefined;
    /** 根据管理员权限过滤账号 */
    admin?: boolean | undefined;
    /** 选择按注册时间或显示名称进行排序 */
    sort?: "newest" | "oldest" | "name_ascending" | "name_descending" | undefined;
    /** 选择页面大小为 25、50 或 100 个账号 */
    page_size?: number | undefined;
  };
  /** 筛选已注册的应用程序页面 */
  getAdminClients: PageQuery & {
    /** 提供最多 200 个字符的字面搜索词 */
    q?: string | undefined;
    /** 选择按注册时间或显示名称进行排序 */
    sort?: "newest" | "oldest" | "name_ascending" | "name_descending" | undefined;
    /** 选择页面大小为 25、50 或 100 个应用 */
    page_size?: number | undefined;
    /** 根据平台和交互模式过滤应用 */
    application_type?:
      "traditional_web" | "spa" | "native" | "wechat_mini" | "alipay_mini" | undefined;
    /** 通过禁用状态过滤应用 */
    disabled?: boolean | undefined;
    /** 通过支持访问过滤应用 */
    allow_impersonation?: boolean | undefined;
  };
  /** 过滤已注册的小程序连接页面 */
  getAdminMiniPrograms: MiniProgramConnectionQuery;
  /** 过滤应用小程序中一页的连接 */
  getAdminClientsByIdMiniPrograms: MiniProgramConnectionQuery;
  /** 过滤一页通知记录 */
  getAdminDeliveries: PageQuery & {
    /** 根据目的地标识符过滤交付项 */
    endpoint_id?: string | undefined;
    /** 根据当前状态过滤交付项 */
    state?: string | undefined;
  };
  /** 过滤一页账号删除请求 */
  getAdminDeletionRequests: PageQuery & {
    /** 根据当前状态过滤请求 */
    status?: string | undefined;
  };
  /** 选择发现的应用中的一个页面 */
  getAdminDynamicClients: PageQuery;
  /** 选择某个账号的审计记录页面 */
  getAdminUsersByUidAudit: PageQuery;
  /** 选择账号活跃会话的页面 */
  getAdminUsersByUidSessions: PageQuery;
  /** 选择账号应用授权的页面 */
  getAdminUsersByUidApps: PageQuery;
  /** 选择账号关联平台身份的一页 */
  getAdminUsersByUidIdentities: PageQuery;
  /** 为所选账号选择一段录制的支持访问页面 */
  getAdminUsersByUidImpersonations: PageQuery;
  /** 选择实例管理凭据历史记录中的一页 */
  getAdminManagementCredentials: PageQuery;
  /** 选择应用注销通知中的一页内容 */
  getAdminClientsByIdLogoutDeliveries: PageQuery;
  /** 过滤一页审计记录 */
  getAdminAudit: PageQuery & AuditFilters;
  /** 过滤审计导出中的记录 */
  getAdminAuditExport: AuditFilters;
  /** 将管理员头像上传到被监控的账号版本 */
  postAdminUsersByUidAvatar: AvatarRevision;
  /** 将管理员头像移除操作与所观察到的账号修订关联起来 */
  deleteAdminUsersByUidAvatar: AvatarRevision;
}
/** 选择已注册操作的查询要求 */
type OperationQuery<K extends ApiOperation> = K extends keyof ApiQueries
  ? Partial<ApiQueries[K]> extends ApiQueries[K]
    ? { query?: ApiQueries[K] }
    : { query: ApiQueries[K] }
  : { query?: never };

/** 为某个操作提供所需的路径参数和主体数据 */
export type OperationInput<K extends ApiOperation> = (keyof OperationParameters<K> extends never
  ? {
      /** 提供操作所需的路径参数 */
      params?: never;
    }
  : {
      /** 提供操作所需的路径参数 */
      params: OperationParameters<K>;
    }) &
  (K extends keyof ApiBodies
    ? {
        /** 提供操作所需的请求载荷 */
        body: ApiBodies[K];
      }
    : {
        /** 提供操作所需的请求载荷 */
        body?: never;
      }) &
  OperationQuery<K> & {
    /** 在调用者中止操作时取消请求 */
    signal?: AbortSignal | undefined;
  };
/** 选择必需的或可选的操作参数 */
export type OperationArguments<K extends ApiOperation> =
  Partial<OperationInput<K>> extends OperationInput<K>
    ? [input?: OperationInput<K>]
    : [input: OperationInput<K>];
/** 解决已注册操作的响应类型 */
export type ApiResponse<K extends ApiOperation> = ApiResponses[K];

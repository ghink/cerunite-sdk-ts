const image = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

/** 标记链接所携带的身份验证消息 */
const linkMarker = "token=";

/** 从控制台创建账号，并编辑其个人资料和头像 */
export async function accountCreationStage(probe, console) {
  const api = console.api("admin");
  const body = {
    email: "contract-managed@example.test",
    display_name: "Contract managed",
    contacts_verified: true,
  };
  const created = await probe.returns(api, "postAdminUsers", { body });
  const uid = created?.user?.uid ?? "missing";
  const params = { uid };
  await probe.returns(api, "getAdminUsers", {
    query: { page: 1, q: "contract" },
  });
  const detail = await probe.returns(api, "getAdminUsersByUid", { params });

  // 将观察到的修订应用到所有个人资料更改和媒体操作中
  const edit = {
    display_name: "Contract managed renamed",
    expected_updated_at: detail?.user?.updated_at,
  };
  const edited = await probe.returns(api, "patchAdminUsersByUid", {
    params,
    body: edit,
  });
  const picture = new Blob([image], { type: "image/png" });
  const query = { expected_updated_at: edited?.updated_at };

  const uploaded = await probe.returns(api, "postAdminUsersByUidAvatar", {
    params,
    query,
    body: picture,
  });
  const current = { expected_updated_at: uploaded?.updated_at };
  await probe.returns(api, "deleteAdminUsersByUidAvatar", {
    params,
    query: current,
  });
  await probe.returns(api, "getAdminUsersByUidAudit", {
    params,
    query: { page: 1 },
  });
  await probe.returns(api, "getAdminUsersByUidLockout", { params });
  return uid;
}

/** 通过电子邮件进行登录和重置，同时支持管理员密码链接和邀请功能 */
export async function mailStage(probe, console, uid, email) {
  const api = console.api("admin");
  await probe.returns(api, "postAdminUsersByUidPasswordLink", {
    params: { uid },
  });
  await probe.deliveredMail("postAdminUsersByUidPasswordLink", linkMarker);
  const invitation = {
    email: "contract-invited@example.test",
    display_name: "Contract invited",
  };
  await probe.returns(api, "postAdminInvitations", { body: invitation });
  await probe.deliveredMail("postAdminInvitations", linkMarker);

  const invitations = await probe.returns(api, "getAdminInvitations", {
    query: { page: 1 },
  });
  const issued = Array.isArray(invitations?.items)
    ? invitations.items.find((item) => item.email === invitation.email)
    : undefined;
  if (!issued?.id)
    probe.problems.push("new invitation is missing from the administrator directory");
  const revoked = await probe.returns(api, "deleteAdminInvitationsById", {
    params: { id: issued?.id ?? "missing" },
  });
  if (revoked?.ok !== true) probe.problems.push("invitation revocation did not confirm completion");

  // 消息中的链接携带了浏览器提供的令牌
  const visitor = probe.browser().api("account");
  await probe.returns(visitor, "postAuthLink", {
    body: { email, purpose: "login" },
  });
  const message = await probe.deliveredMail("postAuthLink", linkMarker);
  const token = { token: linkToken(message) };
  await probe.returns(visitor, "postAuthLinkInspect", { body: token });
  await probe.returns(visitor, "postAuthLinkComplete", { body: token });
  await resetLinkStage(probe, email);
}

/** 确认重置电子邮件后返回密码重置结果 */
async function resetLinkStage(probe, email) {
  const api = probe.browser().api("account");
  await probe.returns(api, "postAuthLink", {
    body: { email, purpose: "reset" },
  });
  const message = await probe.deliveredMail("postAuthLink", linkMarker);
  const body = {
    token: linkToken(message),
    password: "Contract-reset-by-email-2026!",
  };
  const result = await probe.returns(api, "postAuthLinkComplete", { body });
  if (result?.password_reset !== true)
    probe.problems.push("reset link did not confirm the password change");
}

/** 设置并移除账号的凭据和安全措施，并返回分配给该账号的密码 */
export async function accountSafeguardStage(probe, console, subject) {
  const api = console.api("admin");
  const params = { uid: subject.uid };
  const temporary = {
    password: "Contract-temporary-2026!",
    duration_minutes: 30,
  };
  await probe.returns(api, "postAdminUsersByUidTemporaryPassword", {
    params,
    body: temporary,
  });
  await probe.returns(api, "deleteAdminUsersByUidTemporaryPassword", {
    params,
  });
  const issued = await probe.returns(api, "postAdminUsersByUidPassword", {
    params,
  });

  await probe.returns(api, "postAdminUsersByUidTotpPause", {
    params,
    body: { duration_minutes: 30 },
  });
  await probe.returns(api, "deleteAdminUsersByUidTotpPause", { params });
  const passkey = {
    params: { uid: subject.uid, kind: "passkey", id: subject.passkey },
  };
  await probe.returns(api, "deleteAdminUsersByUidFactorsByKindById", passkey);
  const authenticator = { params: { uid: subject.uid, kind: "totp" } };
  await probe.returns(api, "deleteAdminUsersByUidFactorsByKind", authenticator);
  return issued?.initial_password ?? "";
}

/** 使用管理员分配的密码进行登录，并替换原有的登录信息，之后需要重新输入密码 */
export async function forcedChangeStage(probe, subject, issued) {
  const api = probe.browser().api("account");
  const login = { identifier: subject.contact, password: issued };
  const pending = await probe.returns(api, "postAuthLogin", { body: login });
  const change = {
    challenge_id: pending?.challenge_id,
    password: "Contract-replaced-2026!",
  };
  await probe.returns(api, "postAuthPasswordComplete", { body: change });
}

/** 读取账号中的信息，移除会话、授权信息和身份信息，并在所有地方注销账号 */
export async function accountAccessStage(probe, console, subject) {
  const api = console.api("admin");
  const { uid } = subject;
  const page = { params: { uid }, query: { page: 1 } };
  const detail = await probe.returns(api, "getAdminUsersByUid", {
    params: page.params,
  });
  if (!detail?.passkeys?.some((item) => item.id === subject.passkey))
    probe.problems.push("administrator profile lost the enrolled passkey");
  await accountInventoryStage(probe, api, subject, page);

  const session = { params: { uid, id: subject.session } };
  await probe.returns(api, "deleteAdminUsersByUidSessionsById", session);
  const grant = { params: { uid, id: subject.application } };
  await probe.returns(api, "deleteAdminUsersByUidAppsById", grant);
  const identity = { params: { uid, id: subject.identity } };
  await probe.returns(api, "deleteAdminUsersByUidIdentitiesById", identity);
  await probe.returns(api, "postAdminUsersByUidLogoutAll", { params: { uid } });
}

/** 检查每个分页管理员资源清单中已播种的记录 */
async function accountInventoryStage(probe, api, subject, page) {
  const sessions = await probe.returns(api, "getAdminUsersByUidSessions", page);
  if (!sessions?.items?.some((item) => item.id === subject.session))
    probe.problems.push("administrator session inventory lost the stored session");
  const identities = await probe.returns(api, "getAdminUsersByUidIdentities", page);
  if (!identities?.items?.some((item) => item.id === subject.identity))
    probe.problems.push("administrator identity inventory lost the linked platform");

  const apps = await probe.returns(api, "getAdminUsersByUidApps", page);
  const application = apps?.items?.find((item) => item.client_id === subject.application);
  if (application?.protocol !== "oidc" || !application.scopes?.includes("openid"))
    probe.problems.push("administrator application inventory lost the application grant");
}

/** 审核对个人的删除请求，并删除被管理的账号 */
export async function accountRemovalStage(probe, console, uid, person) {
  const api = console.api("admin");
  const account = person.browser.api("account");
  const request = { confirm_uid: person.uid };
  const filed = await probe.returns(account, "postAccountDeletionRequest", {
    body: request,
  });
  await probe.returns(api, "getAdminDeletionRequests", {
    query: { page: 1, status: "pending" },
  });

  const review = {
    params: { uid: person.uid, id: filed?.request?.id ?? "missing" },
    body: { decision: "reject", reason: "Contract review" },
  };
  await probe.returns(api, "postAdminUsersByUidDeletionRequestsByIdReview", review);
  await probe.returns(api, "deleteAdminUsersByUid", {
    params: { uid },
    body: { confirm_uid: uid },
  });
}

/** 读取链接中携带的认证消息中的令牌 */
function linkToken(message) {
  const decoded = message.replace(/=\r?\n/g, "").replace(/=3D/g, "=");
  return decoded.match(/[?&#]token=([A-Za-z0-9_-]{20,})/)?.[1] ?? "";
}

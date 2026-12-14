import { TimeCodes } from "./harness.mjs";

/** 读取浏览器的管理员会话并采用其请求令牌 */
async function adoptConsoleSession(probe, console) {
  const session = await probe.returns(console.api("admin"), "getAdminAuthSession");
  console.csrf.admin = session?.csrf_token;
}

/** 再次使用密码和认证应用程序确认管理员的身份 */
export async function elevationStage(probe, console) {
  const api = console.api();
  const { password, totp_secret: secret } = probe.fixture.administrator;
  const codes = new TimeCodes(secret);
  await probe.returns(api, "getAdminAuthSession");
  const proof = { password, code: await codes.next() };
  const renewed = await probe.returns(api, "postAdminAuthReauth", {
    body: proof,
  });
  console.csrf.admin = renewed?.csrf_token;

  // 会话中的海拔信息已被验证，SDK 会据此为这些路由选择相应的数据
  await probe.returns(api, "postAdminAuthElevate");
  await probe.returns(api, "postAdminAuthTotp", {
    body: { code: await codes.next() },
  });
  await adoptConsoleSession(probe, console);
}

/** 使用通行密钥验证管理员身份，从已注销的浏览器和控制台进行验证 */
export async function passkeyStage(probe, console, passkey) {
  const api = console.api();
  const elevation = await probe.returns(api, "postAdminAuthPasskeyBegin");
  const proof = {
    challenge_id: elevation?.challenge_id,
    credential: passkey.assert(elevation?.public_key),
  };
  await probe.returns(api, "postAdminAuthPasskeyFinish", { body: proof });
  await adoptConsoleSession(probe, console);

  const visitor = probe.browser().api("account");
  const login = await probe.returns(visitor, "postAuthPasskeyBegin");
  const assertion = {
    challenge_id: login?.challenge_id,
    credential: passkey.assert(login?.public_key),
  };
  await probe.returns(visitor, "postAuthPasskeyFinish", { body: assertion });
}

/** 读取实例统计信息、密钥和设置，并允许设备登录，这是后续步骤所需的数据 */
export async function instanceStage(probe, console) {
  const api = console.api("admin");
  await probe.returns(api, "getAdminStats");
  await probe.returns(api, "getAdminSigningKeys");
  await probe.returns(api, "postAdminSigningKeysReload");

  const settings = await probe.returns(api, "getAdminSettings");
  const change = {
    expected_revision: settings?.revision ?? 0,
    device_authorization_enabled: true,
  };
  await probe.returns(api, "patchAdminSettings", { body: change });
  const identifier = probe.fixture.administrator.phone;
  await probe.returns(api, "postAdminSecurityUnlock", { body: { identifier } });
}

/** 管理凭据的轮换与撤销 */
export async function credentialsStage(probe, console) {
  const api = console.api("admin");
  const body = { name: "Contract credential", expires_in_days: 30 };
  const issued = await probe.returns(api, "postAdminManagementCredentials", {
    body,
  });
  const params = { id: issued?.credential?.client_id ?? "missing" };
  await probe.returns(api, "getAdminManagementCredentials", {
    query: { page: 1 },
  });
  await probe.returns(api, "postAdminManagementCredentialsByIdRotate", {
    params,
  });
  await probe.returns(api, "deleteAdminManagementCredentialsById", { params });
}

/** 读取审计日志、其事件目录、一条记录以及导出功能 */
export async function auditStage(probe, console) {
  const api = console.api("admin");
  await probe.returns(api, "getAdminAuditEvents");
  const log = await probe.returns(api, "getAdminAudit", { query: { page: 1 } });
  const params = { id: String(log?.items?.[0]?.id ?? "0") };
  await probe.returns(api, "getAdminAuditById", { params });
  await probe.returns(api, "getAdminAuditExport");
}

/** 请求一个登录账号的手机确认码，并读取传递来的代码 */
async function contactChallenge(probe, api, operation, phone) {
  await probe.endResendInterval(phone);
  const challenge = await probe.returns(api, operation, {
    body: { channel: "phone" },
  });
  const code = await probe.deliveredCode(operation);
  return { challenge_id: challenge?.challenge_id, contact_code: code };
}

/** 通过发送到手机的代码，确认每位受众的管理员身份，无需密码 */
export async function contactProofStage(probe, seeded) {
  const browser = probe.browser(seeded);
  const api = browser.api();
  const codes = new TimeCodes(seeded.totp_secret);
  const account = await contactChallenge(probe, api, "postAuthReauthCode", seeded.phone);
  const first = { ...account, code: await codes.next() };
  const accountSession = await probe.returns(api, "postAuthReauth", {
    body: first,
  });
  browser.csrf.account = accountSession?.csrf_token;

  const administrator = await contactChallenge(probe, api, "postAdminAuthReauthCode", seeded.phone);
  const second = { ...administrator, code: await codes.next() };
  const administratorSession = await probe.returns(api, "postAdminAuthReauth", {
    body: second,
  });
  browser.csrf.admin = administratorSession?.csrf_token;
}

/** 终止控制台的管理员会话 */
export async function consoleDepartureStage(probe, console) {
  await probe.returns(console.api("admin"), "postAdminAuthLogout");
}

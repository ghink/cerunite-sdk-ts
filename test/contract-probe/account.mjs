import { TimeCodes } from "./harness.mjs";
import { recoveredPassword, signIn } from "./sign-in.mjs";

const image = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

/** 在更改自己持有的密码后，将其命名为测试数据账号 */
export const chosenPassword = "Contract-chosen-2026!";

/** 负责轮换和撤销个人访问令牌，并编辑个人资料和头像 */
export async function profileStage(probe, person) {
  const api = person.browser.api("account");
  const recent = { password: recoveredPassword };
  const renewed = await probe.returns(api, "postAuthReauth", { body: recent });
  person.browser.csrf.account = renewed?.csrf_token;

  const token = { name: "Contract token", expires_in_days: 30 };
  const issued = await probe.returns(api, "postAccountPersonalTokens", {
    body: token,
  });
  const params = { id: issued?.credential?.id ?? "missing" };
  await probe.returns(api, "getAccountPersonalTokens", { query: { page: 1 } });
  await probe.returns(api, "postAccountPersonalTokensByIdRotate", { params });
  await probe.returns(api, "deleteAccountPersonalTokensById", { params });

  const profile = { display_name: "Contract person renamed" };
  await probe.returns(api, "patchAccountProfile", { body: profile });
  const picture = new Blob([image], { type: "image/png" });
  await probe.returns(api, "postAccountAvatar", { body: picture });
  await probe.returns(api, "deleteAccountAvatar");
}

/** 启用两步验证，使用它进行登录，更新恢复码，并关闭该功能 */
export async function secondFactorStage(probe, person, fresh) {
  const api = person.browser.api("account");
  const enrolment = await probe.returns(api, "postAccountTotpBegin");
  const codes = new TimeCodes(enrolment?.secret ?? "");
  const confirmation = { body: { code: await codes.next() } };
  const enrolled = await probe.returns(api, "postAccountTotpConfirm", confirmation);
  person.browser.csrf.account = enrolled?.csrf_token;

  // 仅知道密码的浏览器需要输入第二重验证因素
  const login = { identifier: person.phone, password: recoveredPassword };
  const challenged = await probe.returns(fresh.api("account"), "postAuthLogin", { body: login });
  const proof = {
    challenge_id: challenged?.challenge_id,
    code: await codes.next(),
  };
  await probe.returns(fresh.api("account"), "postAuthMfa", { body: proof });

  // 应用程序最多显示三个可接受的代码，因此最后一次更改使用的是恢复代码
  const renewal = { body: { code: await codes.next() } };
  const renewed = await probe.returns(api, "postAccountRecoveryCodes", renewal);
  const recovery = { body: { code: renewed?.recovery_codes?.[0] ?? "" } };
  await probe.returns(api, "postAccountTotpDisable", recovery);

  // 关闭第二个验证因素会结束会话，因此两个浏览器都需要重新登录
  await signIn(probe, person.browser, person.phone, recoveredPassword);
  await signIn(probe, person.second, person.phone, recoveredPassword);
}

/** 列出账号的设备、通行密钥、身份和应用，注册通行密钥并删除其中的一个 */
export async function holdingsStage(probe, browser, own, passkey) {
  const api = browser.api("account");
  await probe.returns(api, "getAccountSessions", { query: { page: 1 } });
  await probe.returns(api, "deleteAccountSessionsById", {
    params: { id: own.session },
  });

  await probe.returns(api, "getAccountPasskeys");
  const challenge = await probe.returns(api, "postAccountPasskeysBegin");
  const enrolment = {
    challenge_id: challenge?.challenge_id,
    name: "Contract authenticator",
    credential: passkey.register(challenge?.public_key),
  };
  await probe.returns(api, "postAccountPasskeysFinish", { body: enrolment });
  await probe.returns(api, "deleteAccountPasskeysById", {
    params: { id: own.passkey },
  });

  await probe.returns(api, "getAccountIdentities", { query: { page: 1 } });
  await probe.returns(api, "deleteAccountIdentitiesById", {
    params: { id: own.identity },
  });
  await probe.returns(api, "getAccountApps", { query: { page: 1 } });
  await probe.returns(api, "deleteAccountAppsById", {
    params: { id: own.application },
  });
}

/** 更改密码和联系人信息，删除请求，并在所有地方注销 */
export async function credentialStage(probe, person, phone) {
  const api = person.browser.api("account");
  const change = {
    current_password: recoveredPassword,
    password: chosenPassword,
  };
  await probe.returns(api, "postAccountPassword", { body: change });
  await signIn(probe, person.browser, person.phone, chosenPassword);

  await probe.endResendInterval(phone);
  const body = { identifier: phone };
  const challenge = await probe.returns(api, "postAccountContactCode", {
    body,
  });
  const proof = {
    challenge_id: challenge?.challenge_id,
    code: await probe.deliveredCode("postAccountContactCode"),
  };
  await probe.returns(api, "postAccountContact", { body: proof });

  // 更改的登录联系人会终止会话，账号将使用新的登录信息登录
  person.phone = phone;
  await signIn(probe, person.browser, phone, chosenPassword);

  await probe.returns(api, "getAccountDeletionRequest");
  const request = { confirm_uid: person.uid };
  const filed = await probe.returns(api, "postAccountDeletionRequest", {
    body: request,
  });
  const params = { id: filed?.request?.id ?? "missing" };
  await probe.returns(api, "postAccountDeletionRequestByIdWithdraw", {
    params,
  });
}

/** 验证该账号是否已在所有设备上注销，从而终止探测中的浏览器操作 */
export async function departureStage(probe, person) {
  await probe.returns(person.browser.api("account"), "postAccountLogoutAll");
}

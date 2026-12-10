/** 将密码命名为已注册测试数据账号的首字母 */
export const firstPassword = "Contract-first-2026!";
/** 在恢复后，将密码所持有的测试数据账号命名为“测试数据” */
export const recoveredPassword = "Contract-recovered-2026!";

/** 请求一个联系人的验证码，并读取传递过来的验证码 */
export async function verification(probe, api, identifier, purpose) {
  const body = { identifier, purpose };
  await probe.endResendInterval(identifier);
  const challenge = await probe.returns(api, "postAuthCode", { body });
  return {
    challenge_id: challenge?.challenge_id,
    code: await probe.deliveredCode("postAuthCode"),
  };
}

/** 读取浏览器的会话并采用其请求令牌 */
export async function adoptSession(probe, browser) {
  const session = await probe.returns(browser.api("account"), "getAuthSession");
  browser.csrf.account = session?.csrf_token;
  return session;
}

/** 通过电话注册一个账号，然后以密码和代码再次注册该账号 */
export async function signInStage(probe, phone) {
  const browser = probe.browser();
  const api = browser.api("account");
  await probe.returns(api, "getPublicConfig");

  // 注册需要验证电话号码，并且需要留下已登录的浏览器信息
  const proof = await verification(probe, api, phone, "register");
  const body = {
    ...proof,
    password: firstPassword,
    display_name: "Contract person",
  };
  await probe.returns(api, "postAuthRegister", { body });
  const session = await adoptSession(probe, browser);
  await probe.returns(api, "postAuthLogout");

  await signIn(probe, browser, phone, firstPassword);

  const second = probe.browser();
  const code = await verification(probe, second.api("account"), phone, "login");
  await probe.returns(second.api("account"), "postAuthCodeLogin", {
    body: code,
  });
  await adoptSession(probe, second);
  return { browser, second, phone, uid: session?.user?.uid };
}

/** 使用密码为浏览器生成令牌，并采用其请求令牌 */
export async function signIn(probe, browser, identifier, password) {
  const body = { identifier, password };
  const result = await probe.returns(browser.api("account"), "postAuthLogin", {
    body,
  });
  await adoptSession(probe, browser);
  return result;
}

/** 从已注销的浏览器中通过代码恢复账号，并重新签署其浏览器的签名 */
export async function recoveryStage(probe, person) {
  const api = probe.browser().api("account");
  const proof = await verification(probe, api, person.phone, "reset");
  const reset = { ...proof, password: recoveredPassword };
  await probe.returns(api, "postAuthReset", { body: reset });

  // 恢复会在每个账号会话结束时结束，因此用户的浏览器需要再次登录
  await signIn(probe, person.browser, person.phone, recoveredPassword);
  await signIn(probe, person.second, person.phone, recoveredPassword);
}

import { createHash, randomBytes } from "node:crypto";

const callback = "https://contract.example.test/callback";

/** 创建应用持有的凭证密钥，以及在开始登录前发送的质询 */
function proofKey() {
  const verifier = randomBytes(32).toString("base64url");
  return {
    verifier,
    challenge: createHash("sha256").update(verifier).digest("base64url"),
  };
}

/** 注册一个公开应用和一个机密应用，编辑它们并读取它们的记录 */
export async function registrationStage(probe, console) {
  const api = console.api("admin");
  const body = {
    name: "Contract application",
    kind: "public",
    redirect_uris: [callback],
    post_logout_redirect_uris: [],
    disabled: false,
    allow_device_authorization: true,
    allow_impersonation: true,
    backchannel_logout_uri: "https://contract.example.test/signed-out",
  };

  // 验证公共记录及其初始消息路由结构
  const created = await probe.returns(api, "postAdminClients", { body });
  const params = { id: created?.client_id ?? "missing" };

  const query = {
    page: 1,
    page_size: 50,
    q: body.name,
    sort: "name_ascending",
    application_type: created?.application_type,
    disabled: false,
    allow_impersonation: true,
  };
  const listed = await probe.returns(api, "getAdminClients", { query });
  if (
    listed?.page !== 1 ||
    listed?.page_size !== 50 ||
    !Array.isArray(listed.items) ||
    !listed.items.some((item) => item.client_id === params.id)
  ) {
    probe.problems.push("the filtered application page omitted the newly registered application");
  }

  const detail = await probe.returns(api, "getAdminClientsById", { params });
  const routes = detail?.messaging?.routes;
  for (const channel of ["email", "sms"]) {
    if (!routes?.[channel] || Array.isArray(routes[channel]) || typeof routes[channel] !== "object")
      probe.problems.push(`new application ${channel} routes are not an object`);
  }
  await probe.returns(api, "patchAdminClientsById", {
    params,
    body: { description: "Contract" },
  });

  await checkConfidentialSecret(probe, api, body);
  return params.id;
}

/** 旋转机密注册密钥并删除测试应用 */
async function checkConfidentialSecret(probe, api, body) {
  const confidential = {
    ...body,
    name: "Contract service",
    kind: "confidential",
    allow_device_authorization: false,
    backchannel_logout_uri: "",
  };
  const service = await probe.returns(api, "postAdminClients", {
    body: confidential,
  });
  const owner = { id: service?.client_id ?? "missing" };
  await probe.returns(api, "postAdminClientsByIdRotateSecret", {
    params: owner,
  });
  await probe.returns(api, "deleteAdminClientsById", { params: owner });
}

/** 在浏览器浏览实例时跟踪其路径，不离开浏览器窗口，并返回到当前位置 */
async function navigate(probe, browser, address) {
  const target = new URL(address, probe.fixture.origin);
  const local = probe.fixture.origin + target.pathname + target.search;
  const response = await browser.send(local, { redirect: "manual" });
  return new URL(response.headers.get("location") ?? "", probe.fixture.origin);
}

/** 启动浏览器登录应用程序，授予所需授权同意，并签署应用程序文件 */
export async function consentStage(probe, person, application) {
  const key = proofKey();
  const query = new URLSearchParams({
    client_id: application,
    redirect_uri: callback,
    response_type: "code",
    scope: "openid",
    state: "contract",
    code_challenge: key.challenge,
    code_challenge_method: "S256",
  });
  const prompt = await navigate(probe, person.browser, `/authorize?${query}`);
  const id = prompt.searchParams.get("request") ?? "missing";

  const api = person.browser.api("account");
  await probe.returns(api, "getOidcInteractionById", { params: { id } });
  const decision = { params: { id }, body: { accept: true } };
  const granted = await probe.returns(api, "postOidcInteractionById", decision);

  // 该应用会交换接收到的代码，该代码会为该人的会话进行签名认证
  const returned = await navigate(probe, person.browser, granted?.redirect_uri ?? "/");
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: application,
    code: returned.searchParams.get("code") ?? "",
    redirect_uri: callback,
    code_verifier: key.verifier,
  });
  const response = await fetch(probe.fixture.origin + "/oauth/token", {
    method: "POST",
    body: form,
  });
  if (!response.ok) probe.problems.push(`application sign-in: failed with ${response.status}`);
}

/** 读取在用户注销后通知的应用已发送的注销通知 */
export async function signOutNoticeStage(probe, console, application) {
  const params = { id: application };
  await probe.returns(console.api("admin"), "getAdminClientsByIdLogoutDeliveries", {
    params,
    query: { page: 1 },
  });
}

/** 启动设备的登录流程以进行应用访问，并从已登录的浏览器中批准该登录 */
export async function deviceStage(probe, person, application) {
  const form = new URLSearchParams({ client_id: application, scope: "openid" });
  const response = await fetch(probe.fixture.origin + "/device_authorization", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form,
  });
  const started = await response.json();
  if (!response.ok)
    probe.problems.push(`device authorisation: failed with ${response.status} ${started.error}`);
  const code = started.user_code ?? "";

  const api = person.browser.api("account");
  const claimed = await probe.returns(api, "postDeviceClaim", {
    body: { user_code: code },
  });
  const params = { id: claimed?.request_id ?? "missing" };
  await probe.returns(api, "getDeviceInteractionById", { params });
  await probe.returns(api, "postDeviceInteractionById", {
    params,
    body: { accept: true },
  });
}

/** 为账号发出冒充票据，列出该票据并撤销其效力 */
export async function impersonationStage(probe, console, application, uid) {
  const api = console.api("admin");
  const body = {
    client_id: application,
    scopes: ["openid"],
    code_challenge: proofKey().challenge,
    reason: "Contract support request",
  };
  const params = { uid };
  const issued = await probe.returns(api, "postAdminUsersByUidImpersonations", {
    params,
    body,
  });
  await probe.returns(api, "getAdminUsersByUidImpersonations", {
    params,
    query: { page: 1 },
  });
  const ticket = { uid, id: issued?.impersonation?.id ?? "missing" };
  await probe.returns(api, "deleteAdminUsersByUidImpersonationsById", {
    params: ticket,
  });
}

import assert from "node:assert/strict";
import { webcrypto, createHash } from "node:crypto";
import { Client, MemoryTransactions, webCryptoAdapter } from "../../dist/index.js";

/** 对签发方测试数据响应进行编码 */
function json(value, status = 200) {
  return { status, body: JSON.stringify(value) };
}

/** 返回支持会话测试数据所使用的端点元数据 */
function discovery(issuer) {
  return json({
    issuer,
    authorization_endpoint: issuer + "/authorize",
    token_endpoint: issuer + "/token",
    userinfo_endpoint: issuer + "/userinfo",
    jwks_uri: issuer + "/keys",
    revocation_endpoint: issuer + "/revoke",
    end_session_endpoint: issuer + "/end_session",
  });
}

/** 验证支持工单交换功能，并返回其限定的访问凭据 */
function exchange(request, config, state) {
  const form = new URLSearchParams(request.body);
  assert.equal(form.get("grant_type"), "urn:ietf:params:oauth:grant-type:token-exchange");
  assert.equal(form.get("subject_token_type"), "urn:cerunite:token-type:impersonation_token");
  assert.equal(form.get("requested_token_type"), "urn:ietf:params:oauth:token-type:access_token");
  assert.equal(form.get("client_id"), config.clientID);
  assert.equal(form.size, 6);
  const challenge = createHash("sha256").update(form.get("code_verifier")).digest("base64url");
  assert.equal(challenge, state.challenge);
  assert.equal(request.headers["Authorization"], undefined);

  if (state.tokenFail) {
    return json(
      {
        error: "invalid_grant",
        error_description: "secret-ticket-do-not-echo",
      },
      400,
    );
  }
  const response = {
    access_token: "support-access-secret",
    issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
    token_type: "bEaReR",
    expires_in: 300,
    scope: "profile openid",
  };
  state.changeResponse(response);
  return json(response);
}

/** 在测试数据释放后返回支持个人资料 */
async function profile(request, state) {
  assert.equal(request.headers["Authorization"], "Bearer support-access-secret");
  if (state.releaseProfile) await state.releaseProfile;
  const response = {
    sub: "target-uid",
    act: { sub: "actor-uid" },
    name: "Example",
  };
  state.changeProfile(response);
  return json(response);
}

/** 验证撤销操作是否使用了已颁发的凭据 */
function revoke(request, state) {
  assert.equal(new URLSearchParams(request.body).get("token"), "support-access-secret");
  return { status: state.revokeFail ? 503 : 200, body: "" };
}

/** 在发送支持请求之前，记录并验证携带凭据的请求 */
async function transport(request, config, state) {
  state.calls.push(request);
  const address = new URL(request.url);
  assert.equal(address.origin, config.issuer);
  assert.equal(address.search, "");
  assert.equal(request.headers.Cookie, undefined);

  switch (address.pathname) {
    case "/.well-known/openid-configuration":
      return discovery(config.issuer);
    case "/token":
      return exchange(request, config, state);
    case "/userinfo":
      return profile(request, state);
    case "/revoke":
      return revoke(request, state);
    default:
      return assert.fail("unexpected endpoint (no JWT, refresh or logout in this flow)");
  }
}

/** 创建具有明确签发方和时间控制的冒充流程 */
export function fixture() {
  const state = {
    calls: [],
    now: Date.now(),
    /** 颁发访问凭据，不进行修改 */
    changeResponse() {},
    /** 不修改返回的支撑个人资料 */
    changeProfile() {},
  };

  /** 读取测试数据的时间戳 */
  const now = () => state.now;
  const store = new MemoryTransactions(now);
  const config = {
    issuer: "https://id.example.test",
    clientID: "support-client",
    redirectURI: "https://app.example.test/callback",
    transactions: store,
    crypto: webCryptoAdapter(webcrypto),
    now,
    /** 将请求通过内存中的签发方进行传递 */
    transport: (request) => transport(request, config, state),
  };
  const client = new Client(config);

  // 公开用于修改签发方响应和同步决策的控制措施
  return {
    client,
    config,
    store,
    calls: state.calls,
    /** 开始支持流程并保留预期的质询 */
    async begin() {
      const flow = await client.beginImpersonation({
        subject: "target-uid",
        actor: "actor-uid",
        scopes: ["openid", "profile"],
      });
      state.challenge = flow.codeChallenge;
      return flow;
    },
    /** 将测试数据票证替换为当前的支持流程 */
    complete: (flow) => client.completeImpersonation(flow.state, "A".repeat(43)),

    /** 统计对某个签发方路径的调用次数 */
    count: (path) => state.calls.filter((call) => new URL(call.url).pathname === path).length,

    ...issuerControls(state),
  };
}

/** 允许对测试数据签发方的响应、时间以及预期的质询进行更改 */
function issuerControls(state) {
  return {
    /** 替换下一次交换所需的质询 */
    expectChallenge(value) {
      state.challenge = value;
    },
    /** 替换已颁发的凭据所应用的更改 */
    response(change) {
      state.changeResponse = change;
    },
    /** 替换返回的身份信息所应用的更改 */
    profile(change) {
      state.changeProfile = change;
    },
    /** 配置签发方以拒绝撤销 */
    setRevokeFail(value) {
      state.revokeFail = value;
    },

    /** 配置签发方以拒绝令牌交换 */
    setTokenFail(value) {
      state.tokenFail = value;
    },
    /** 推进测试数据时钟 */
    advance(milliseconds) {
      state.now += milliseconds;
    },
    /** 等待下一个支持个人资料请求，直到有信号解决 */
    gate(promise) {
      state.releaseProfile = promise;
    },
  };
}

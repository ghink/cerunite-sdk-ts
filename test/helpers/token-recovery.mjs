import assert from "node:assert/strict";
import { generateKeyPairSync, sign, webcrypto } from "node:crypto";
import { Client, base64url, webCryptoAdapter } from "../../dist/index.js";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const otherKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const publicKey = keys.publicKey.export({ format: "jwk" });

/** 为凭据恢复测试数据提供签发方元数据 */
function recoveryDiscovery(issuer) {
  return {
    issuer,
    authorization_endpoint: issuer + "/authorise",
    token_endpoint: issuer + "/token",
    jwks_uri: issuer + "/keys",
    userinfo_endpoint: issuer + "/userinfo",
    revocation_endpoint: issuer + "/revoke",
    end_session_endpoint: issuer + "/logout",
  };
}

/** 签署恢复操作保留的精确响应 */
function recoveryResponse(state, issuer) {
  const header = base64url(Buffer.from(JSON.stringify({ alg: "RS256", kid: state.kid })));

  const claims = base64url(
    Buffer.from(
      JSON.stringify({
        iss: issuer,
        sub: "account",
        aud: "client",
        nonce: state.nonce,
        sid: state.sid,
        iat: Math.floor(state.now / 1000),
        exp: Math.floor(state.now / 1000) + 600,
        ...state.claims,
      }),
    ),
  );
  const input = header + "." + claims;
  const key = state.badSignature ? otherKeys.privateKey : keys.privateKey;

  return {
    access_token: "private-access-" + state.exchanges,
    refresh_token: "private-refresh-" + state.exchanges,
    id_token: input + "." + base64url(sign("RSA-SHA256", Buffer.from(input), key)),
    token_type: "Bearer",
    expires_in: 600,
  };
}

/** 返回与测试数据相关的本地最小结果 */
function recoveryNative(state, path, request, redirectURI) {
  if (path === "/native/v1/login") {
    state.native = JSON.parse(request.body);
    state.nonce = state.native.nonce;
    return {
      request_handle: "a".repeat(43),
      expires_in: 600,
      status: "pending",
    };
  }
  assert.equal(path, "/native/v1/result");
  return {
    status: "complete",
    state: state.native.state,
    redirect_uri: redirectURI,
    code: "private-code",
    expires_in: 60,
  };
}

/** 创建一个具有可控密钥轮换和撤销功能的传输层 */
function recoveryTransport(state, issuer, redirectURI) {
  return async (request) => {
    const path = new URL(request.url).pathname;
    state.calls.push({ path, body: request.body });

    if (path === "/keys") {
      await state.onKeys?.();
      return {
        status: state.keyStatus,
        body: JSON.stringify({
          keys: state.published.map((kid) => ({ ...publicKey, kid })),
        }),
      };
    }

    if (path === "/revoke") return { status: state.revokeStatus, body: "" };
    if (path === "/token") {
      state.exchanges++;
      state.requestedAt = state.now;
      await state.onExchange?.();
      state.lastResponse = recoveryResponse(state, issuer);
      return { status: 200, body: JSON.stringify(state.lastResponse) };
    }

    const body = path.startsWith("/native/")
      ? recoveryNative(state, path, request, redirectURI)
      : recoveryDiscovery(issuer);
    return { status: 200, body: JSON.stringify(body) };
  };
}

/** 为凭据恢复测试创建真实签名的签发方 */
export function recoveryFixture(ClientClass = Client) {
  const issuer = "https://issuer.example.test";
  const redirectURI = "https://app.example.test/callback";
  const frontchannel = "https://app.example.test/frontchannel";

  const state = {
    now: Date.now(),
    calls: [],
    exchanges: 0,
    kid: "current",
    published: ["current"],
    keyStatus: 200,
    revokeStatus: 200,
    claims: {},
    sid: "original-session",
    badSignature: false,
    nonce: undefined,
    onExchange: undefined,
    onKeys: undefined,
    onVerify: undefined,
  };

  const crypto = webCryptoAdapter(webcrypto);
  const client = new ClientClass({
    issuer,
    redirectURI,
    clientID: "client",
    frontchannelLogoutURI: frontchannel,
    transport: recoveryTransport(state, issuer, redirectURI),
    /** 返回受控的协议时钟 */
    now: () => state.now,
    crypto: {
      ...crypto,
      /** 在可选的受控延迟后验证真实签名 */
      async verifyRS256(...args) {
        await state.onVerify?.();
        return crypto.verifyRS256(...args);
      },
    },
  });

  /** 通过公共客户端完成浏览器登录 */
  async function login() {
    const address = new URL(await client.beginLogin({ scopes: ["openid", "offline_access"] }));
    state.nonce = address.searchParams.get("nonce");
    const completion = await client.completeLogin(
      redirectURI + "?code=private-code&state=" + address.searchParams.get("state"),
    );
    return completion.tokens;
  }
  return { client, state, issuer, redirectURI, frontchannel, login };
}

/** 在下一个令牌请求开始之后，旋转签名密钥 */
export function interruptVerification(state) {
  state.onExchange = () => {
    state.kid = "rotated";
    state.keyStatus = 503;
    state.now += 10001;
    state.onExchange = undefined;
  };
}

/** 在失败获取限流后恢复旋转后的密钥 */
export function restoreVerification(state) {
  state.keyStatus = 200;
  state.published = ["rotated"];
  state.now += 10001;
}

/** 创建一个门控，用于标识异步操作何时开始 */
export function verificationGate() {
  let enter, release;
  const entered = new Promise((resolve) => {
    enter = resolve;
  });
  const released = new Promise((resolve) => {
    release = resolve;
  });
  return {
    entered,
    release,
    /** 等待测试释放操作 */
    async wait() {
      enter();
      await released;
    },
  };
}

/** 创建独立的浏览器存储，无需跨标签页通知 */
export function recoveryStorage() {
  const values = new Map();
  return {
    events: new EventTarget(),
    storage: {
      /** 统计保留的注销记录数量 */
      get length() {
        return values.size;
      },
      /** 选择存储的注销密钥 */
      key(index) {
        return [...values.keys()][index] ?? null;
      },
      /** 读取一条注销记录 */
      getItem(key) {
        return values.get(key) ?? null;
      },

      /** 写入一条注销记录 */
      setItem(key, value) {
        values.set(key, value);
      },
      /** 删除一条注销记录 */
      removeItem(key) {
        values.delete(key);
      },
    },
  };
}

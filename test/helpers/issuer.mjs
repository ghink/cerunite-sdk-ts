import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign, webcrypto } from "node:crypto";
import {
  Client,
  MemoryTransactions,
  SdkError,
  errorAs,
  base64url,
  webCryptoAdapter,
} from "../../dist/index.js";

/** 为测试数据中的签发方命名 */
export const issuer = "https://id.example.test";
/** 为 测试数据 应用的已注册登录回调命名 */
export const redirectURI = "https://app.example.test/callback";
/** 保存测试数据签发方的签名密钥对 */
export const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const otherKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
/** 发布测试数据签发方的验证密钥 */
export const publicKey = {
  ...keys.publicKey.export({ format: "jwk" }),
  kid: "current",
  alg: "RS256",
  use: "sig",
};

/** 根据稳定类别匹配失败 */
export function failsWith(...faults) {
  return (error) => {
    const sdk = errorAs(error, SdkError);
    return sdk !== undefined && faults.some((fault) => sdk.is(fault));
  };
}

/** 计算一个 SHA-256 摘要 */
export function sha(value) {
  return createHash("sha256").update(value).digest();
}

/** 将值包装为成功的 JSON 传输响应 */
export function json(value) {
  return { status: 200, body: JSON.stringify(value) };
}

/** 创建浏览器存储，其写入操作会通过存储事件通知其他视图 */
export function sharedSessionStorage() {
  const items = new Map(),
    views = [];

  /** 通知其他所有视图关于已更改的条目 */
  function notify(storage, key, value, oldValue) {
    for (const view of views) {
      if (view.storage === storage) continue;
      queueMicrotask(() => {
        const event = new Event("storage");
        const detail = { key, newValue: value, oldValue };
        Object.assign(event, { ...detail, storageArea: view.storage });
        view.events.dispatchEvent(event);
      });
    }
  }

  return () => {
    const storage = {
      /** 统计存储的条目数量 */
      get length() {
        return items.size;
      },
      /** 返回存储索引处的密钥 */
      key(index) {
        return [...items.keys()][index] ?? null;
      },
      /** 读取存储的条目 */
      getItem(key) {
        return items.get(key) ?? null;
      },

      /** 写入条目并在其发生变化时通知其他视图 */
      setItem(key, value) {
        const oldValue = items.get(key) ?? null;
        items.set(key, value);
        if (oldValue !== value) notify(storage, key, value, oldValue);
      },
      /** 删除存储的条目 */
      removeItem(key) {
        items.delete(key);
      },
      /** 删除所有存储的条目 */
      clear() {
        items.clear();
      },
    };

    const view = { storage, events: new EventTarget() };
    views.push(view);
    return view;
  };
}

/** 创建由传输层和签名者共享的可变签发方行为 */
function issuerState() {
  return {
    now: Date.now(),
    calls: [],
    auth: undefined,
    mini: undefined,
    responseOverride: undefined,
    refreshSubject: "user-123",
    userinfoSubject: "user-123",
    badClaims: {},
    badHeader: {},
    badSignature: false,
    keysReturned: [publicKey],
    discoveryChange: {},
  };
}

/** 为当前签发方状态生成令牌响应 */
function signedTokens(state, nonce) {
  const accessToken = "access-secret-" + base64url(randomBytes(12));
  const claims = {
    iss: issuer,
    sub: state.refreshSubject,
    aud: "client",
    iat: Math.floor(state.now / 1000),
    exp: Math.floor(state.now / 1000) + 600,
    nonce,
    at_hash: base64url(sha(accessToken).subarray(0, 16)),
    ...state.badClaims,
  };
  const header = { alg: "RS256", typ: "JWT", kid: "current" };
  const input =
    base64url(Buffer.from(JSON.stringify({ ...header, ...state.badHeader }))) +
    "." +
    base64url(Buffer.from(JSON.stringify(claims)));

  const key = state.badSignature ? otherKeys.privateKey : keys.privateKey;
  return {
    access_token: accessToken,
    id_token: input + "." + base64url(sign("RSA-SHA256", Buffer.from(input), key)),
    refresh_token: "refresh-secret-" + base64url(randomBytes(16)),
    token_type: "Bearer",
    expires_in: 600,
  };
}

/** 在验证客户端和绑定后，响应令牌端点 */
function tokenResponse(state, request) {
  const form = new URLSearchParams(request.body);
  assert.equal(form.get("client_id"), "client");
  if (form.get("grant_type") === "refresh_token") return json(signedTokens(state, undefined));

  const flow = state.mini ?? state.auth;
  assert.equal(form.get("redirect_uri"), flow.redirect_uri);
  assert.equal(base64url(sha(form.get("code_verifier"))), flow.code_challenge);
  return json(signedTokens(state, flow.nonce));
}

/** 处理测试数据中的原生登录端点以完成测试事务 */
function nativeResponse(state, request) {
  if (request.url.endsWith("/native/v1/login")) {
    state.mini = JSON.parse(request.body);
    assert.equal(state.mini.openid, undefined);
    assert.equal(state.mini.code_verifier, undefined);
    assert.equal(state.mini.platform_code, "platform-code");
    return json({
      request_handle: "a".repeat(43),
      expires_in: 600,
      status: "pending",
    });
  }
  if (request.url.endsWith("/native/v1/cancel")) return json({ status: "denied" });

  // 在释放一次性结果之前，先检查存储的标识符和凭证
  assert.ok(request.url.endsWith("/native/v1/result"));
  const mini = state.mini,
    body = JSON.parse(request.body);
  assert.equal(body.request_handle, "a".repeat(43));
  assert.equal(base64url(sha(body.code_verifier)), mini.code_challenge);
  if (mini.pending-- > 0) return json({ status: "pending" });
  return json({
    status: mini.denied ? "denied" : "complete",
    state: mini.wrongState ? "evil-state" : mini.state,
    redirect_uri: mini.redirect_uri,
    code: "one-time-code",
    expires_in: 60,
  });
}

/** 创建用于记录每个请求的签发方传输层 */
function issuerTransport(state) {
  const doc = {
    issuer,
    authorization_endpoint: issuer + "/authorize",
    token_endpoint: issuer + "/oauth/token",
    jwks_uri: issuer + "/keys",
    userinfo_endpoint: issuer + "/userinfo",
    revocation_endpoint: issuer + "/revoke",
    end_session_endpoint: issuer + "/end_session",
  };

  return async (request) => {
    state.calls.push(request);
    const overridden = await state.responseOverride?.(request);
    if (overridden) return overridden;
    assert.equal(new URL(request.url).origin, issuer);
    const path = new URL(request.url).pathname;

    if (path === "/.well-known/openid-configuration")
      return json({ ...doc, ...state.discoveryChange });
    if (path === "/keys") return json({ keys: state.keysReturned });
    if (path === "/oauth/token") return tokenResponse(state, request);
    if (path.startsWith("/native/v1/")) return nativeResponse(state, request);
    if (path === "/userinfo") return json({ sub: state.userinfoSubject, name: "Test user" });
    if (path === "/revoke") return { status: 200, body: "" };
    return assert.fail("unexpected issuer endpoint");
  };
}

/** 暴露了稍后会改变的签发方响应的控制项 */
function issuerControls(state) {
  return {
    /** 覆盖后续 ID 令牌的声明 */
    setClaims: (claims) => (state.badClaims = claims),
    /** 拦截后续的传输请求 */
    setResponse: (handler) => (state.responseOverride = handler),
    /** 覆盖后续 ID 令牌的受保护标头 */
    setHeader: (header) => (state.badHeader = header),
    /** 使用未发布的密钥对后续 ID 令牌进行签名 */
    setBadSignature: () => (state.badSignature = true),
    /** 替换已发布的签名密钥 */
    setKeys: (published) => (state.keysReturned = published),

    /** 推进共享协议时钟 */
    advance: (milliseconds) => (state.now += milliseconds),
    /** 覆盖发现文档的字段 */
    setDiscovery: (change) => (state.discoveryChange = change),
    /** 更改刷新后的 ID 令牌的主体 */
    setRefreshSubject: (subject) => (state.refreshSubject = subject),
    /** 修改由个人资料端点返回的主题 */
    setUserinfoSubject: (subject) => (state.userinfoSubject = subject),
    /** 返回签发方接收到的原生登录请求 */
    getMini: () => state.mini,
  };
}

/** 创建具有可控签名签发方的选定版本的客户端 */
export function fixture(
  crypto = webCryptoAdapter(webcrypto),
  extraConfig = {},
  ClientClass = Client,
) {
  const state = issuerState();
  const store = new MemoryTransactions(() => state.now);
  const config = {
    issuer,
    redirectURI,
    clientID: "client",
    crypto,
    transport: issuerTransport(state),
    transactions: store,
    /** 读取共享协议时钟 */
    now: () => state.now,
    ...extraConfig,
  };
  const client = new ClientClass(config);

  /** 启动登录并记录签发方的授权请求 */
  async function begin(options = {}, source = client) {
    const scopes = ["openid", "profile", "offline_access"];
    const url = new URL(await source.beginLogin({ scopes, ...options }));
    state.auth = Object.fromEntries(url.searchParams);
    return url;
  }

  /** 为已启动的登录构建回调地址 */
  function callback(parameters = { code: "one-use-code" }) {
    const address = new URL(config.redirectURI);
    for (const [field, value] of Object.entries({
      ...parameters,
      state: state.auth.state,
    }))
      address.searchParams.set(field, value);
    return address.href;
  }

  /** 完成已开始的登录并返回验证后的令牌 */
  async function complete() {
    return (await client.completeLogin(callback())).tokens;
  }

  return {
    client,
    store,
    calls: state.calls,
    config,
    begin,
    callback,
    complete,
    /** 签名一个与 nonce 绑定的令牌响应 */
    token: (nonce) => signedTokens(state, nonce),
    ...issuerControls(state),
  };
}

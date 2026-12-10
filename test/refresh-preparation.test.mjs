import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, webcrypto } from "node:crypto";
import {
  Client,
  ErrJWKSRefreshLimited,
  ErrJWKSInvalid,
  ErrTransactionMissing,
  RequestError,
  SdkError,
  base64url,
  webCryptoAdapter,
} from "../dist/index.js";

const issuer = "https://issuer.example.test";
const redirectURI = "https://app.example.test/callback";
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const publicKey = {
  ...keys.publicKey.export({ format: "jwk" }),
  kid: "current",
};

/** 为准备回归测试数据，生成签发方的响应签名 */
function tokenResponse(now, nonce) {
  const header = base64url(Buffer.from(JSON.stringify({ alg: "RS256", kid: "current" })));

  const claims = base64url(
    Buffer.from(
      JSON.stringify({
        iss: issuer,
        sub: "account",
        aud: "client",
        nonce,
        iat: Math.floor(now / 1000),
        exp: Math.floor(now / 1000) + 600,
      }),
    ),
  );
  const input = header + "." + claims;

  return {
    access_token: "private-access",
    refresh_token: "private-refresh-" + now,
    id_token: input + "." + base64url(sign("RSA-SHA256", Buffer.from(input), keys.privateKey)),
    token_type: "Bearer",
    expires_in: 600,
  };
}

/** 为隔离的签发方提供有效的发现元数据 */
function discovery() {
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

/** 创建一个密钥可用性和请求排序可控的签发方 */
function preparationFixture() {
  const state = {
    now: Date.now(),
    keyStatus: 200,
    invalidKeys: false,
    calls: [],
    nonce: undefined,
  };

  /** 提供受控的签发方元数据及凭据响应 */
  const transport = async (request) => {
    const path = new URL(request.url).pathname;
    state.calls.push(path);
    if (path === "/keys") {
      return {
        status: state.keyStatus,
        headers: { "cache-control": state.cacheControl, age: state.age },
        body: JSON.stringify({ keys: state.invalidKeys ? [] : [publicKey] }),
      };
    }
    const data = path === "/token" ? tokenResponse(state.now, state.nonce) : discovery();
    return { status: 200, body: JSON.stringify(data) };
  };

  const client = new Client({
    issuer,
    redirectURI,
    clientID: "client",
    transport,
    crypto: webCryptoAdapter(webcrypto),
    /** 返回测试数据的当前协议时钟 */
    now: () => state.now,
  });

  const original = {
    accessToken: "original-access",
    refreshToken: "original-refresh",
    idToken: "original-id",
    expiresAt: state.now + 600000,
    claims: {
      iss: issuer,
      sub: "account",
      aud: "client",
      iat: state.now / 1000,
      exp: state.now / 1000 + 600,
    },
  };
  return { client, state, original };
}

/** 在密钥准备不可用期间，验证没有发生凭据交换 */
function assertNoExchange(state, previous) {
  assert.equal(state.calls.filter((path) => path === "/token").length, previous);
}

for (const warm of [false, true]) {
  test(`refresh prepares signing keys with ${warm ? "expired" : "cold"} cache`, async () => {
    const { client, state, original } = preparationFixture();
    const tokens = warm ? await client.refresh(original) : original;
    const previous = warm ? 1 : 0;
    if (warm) state.now += 900001;
    state.keyStatus = 503;

    await assert.rejects(
      client.refresh(tokens),
      (error) => error instanceof RequestError && error.status === 503,
    );
    assertNoExchange(state, previous);
    await assert.rejects(
      client.refresh(tokens),
      (error) => error instanceof SdkError && error.is(ErrJWKSRefreshLimited),
    );
    assertNoExchange(state, previous);

    state.keyStatus = 200;
    state.now += 10001;
    const result = await client.refresh(tokens);
    assert.equal(result.claims.sub, "account");
    assert.notEqual(result.refreshToken, tokens.refreshToken);
    assert.equal(state.calls.filter((path) => path === "/token").length, previous + 1);
    assert.deepEqual(state.calls.slice(-2), ["/keys", "/token"]);
  });
}

test("refresh uses current signing keys during an issuer key outage", async () => {
  const { client, state, original } = preparationFixture();
  const tokens = await client.refresh(original);
  state.keyStatus = 503;
  state.now += 1000;
  assert.equal((await client.refresh(tokens)).claims.sub, "account");
  assert.equal(state.calls.filter((path) => path === "/keys").length, 1);
});

test("signing key preparation follows the issuer cache lifetime", async () => {
  for (const [policy, elapsed, expected, age] of [
    ['private="other,extension", max-age="2"', 2000, 2],
    ["max-age=2", 1999, 1],
    ["max-age=60", 4999, 1, "55"],
    ["max-age=60", 5000, 2, "55"],
    ["max-age=60", 0, 4, "60"],
    ["MAX-AGE=0", 0, 4],
    ["max-age=invalid", 0, 4],
    ["max-age=86400", 3599999, 1],
    ["max-age=86400", 3600000, 2],
    ["max-age=40, max-age=5", 0, 4],
    ["max-age=300, no-cache", 0, 4],
    ["no-store", 0, 4],
  ]) {
    const { client, state, original } = preparationFixture();
    state.cacheControl = policy;
    state.age = age;

    const first = await client.refresh(original);
    state.now += elapsed;
    await client.refresh(first);
    assert.equal(state.calls.filter((path) => path === "/keys").length, expected, policy);
  }
});

test("a changed signing key address has independent retrieval and failure backoff", async () => {
  const { IDTokenVerifier } = await import("../dist/internal/id-token-verifier.js");
  const calls = [];
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const verifier = new IDTokenVerifier({
    /** 在并发加载过程中保持缓存截止日期不变 */
    clock: () => 1000,
    /** 延迟或拒绝选定的密钥检索 */
    async signingKeys(uri) {
      calls.push(uri);
      if (uri === "previous") await pending;
      if (uri === "unavailable") throw new SdkError(ErrJWKSInvalid, { operation: "keys.load" });
      return { keys: [{ ...publicKey, kid: uri }], expiresAt: 60000 };
    },
  });

  const old = verifier.prepare({ jwks_uri: "previous" });
  await assert.rejects(verifier.prepare({ jwks_uri: "unavailable" }));
  const current = { jwks_uri: "current" };
  assert.equal((await verifier.prepare(current))[0].jwk.kid, "current");
  release();
  await old;
  assert.equal((await verifier.prepare(current))[0].jwk.kid, "current");
  assert.deepEqual(calls, ["previous", "unavailable", "current"]);
});

test("invalid signing keys prevent refresh exchange", async () => {
  const { client, state, original } = preparationFixture();
  state.invalidKeys = true;
  await assert.rejects(
    client.refresh(original),
    (error) => error instanceof SdkError && error.is(ErrJWKSInvalid),
  );
  assertNoExchange(state, 0);
});

test("browser code exchange waits for signing key preparation", async () => {
  const { client, state } = preparationFixture();
  const address = new URL(await client.beginLogin());
  state.nonce = address.searchParams.get("nonce");
  state.keyStatus = 503;
  const callback = redirectURI + "?code=private-code&state=" + address.searchParams.get("state");
  await assert.rejects(
    client.completeLogin(callback),
    (error) => error instanceof RequestError && error.status === 503,
  );
  assertNoExchange(state, 0);

  // 在签名密钥后，恢复原始的回调
  state.keyStatus = 200;
  state.now += 11000;
  const results = await Promise.allSettled([
    client.completeLogin(callback),
    client.completeLogin(callback),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  const refused = results.find((result) => result.status === "rejected");
  assert.ok(refused.reason.is(ErrTransactionMissing));
  assertNoExchange(state, 1);
});

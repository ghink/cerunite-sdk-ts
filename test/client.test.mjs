import { createRequire } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import { randomBytes, sign, webcrypto } from "node:crypto";
import {
  Client,
  SdkError,
  AuthorisationError,
  ErrAccessTokenHashMismatch,
  ErrAuthorisationDenied,
  ErrCallbackInvalid,
  ErrCallbackMismatch,
  ErrClientIDInvalid,
  ErrEndpointUntrusted,
  ErrFrontchannelRequestInvalid,
  ErrFrontchannelURIInvalid,
  ErrSessionTokensUnverified,
  ErrIDTokenClaimsInvalid,
  ErrIDTokenInvalid,
  ErrIDTokenNotYetValid,
  ErrIssuerInvalid,
  ErrJWKSInvalid,
  ErrResultMismatch,
  ErrSigningKeyUnknown,
  ErrSecureRandomUnavailable,
  ErrLogoutStateUnavailable,
  ErrRefreshAlreadyUsed,
  ErrRefreshUncertain,
  ErrNetworkError,
  BrowserSessions,
  RequestError,
  BrowserTransactions,
  base64url,
  webCryptoAdapter,
  fetchTransport,
  ErrIssuerMismatch,
  ErrResponseTooLarge,
  ErrSessionChanged,
  ErrSessionLoggedOut,
  ErrSessionMissing,
  ErrSubjectMismatch,
  ErrTransactionBusy,
  ErrTransactionInvalid,
  ErrTransactionMissing,
  ErrURLUnsafe,
} from "../dist/index.js";
import { miniCryptoAdapter, wechatRandomBytes } from "../dist/mini.js";
import {
  failsWith,
  fixture,
  issuer,
  json,
  keys,
  publicKey,
  redirectURI,
  sha,
  sharedSessionStorage,
} from "./helpers/issuer.mjs";

test("login binds every registered query value when an issuer adds its response", async () => {
  const registered = redirectURI + "?tenant=blue&tag=first&tag=second";
  const f = fixture(undefined, { redirectURI: registered });
  const request = await f.begin();
  assert.equal(request.searchParams.get("redirect_uri"), registered);
  const state = request.searchParams.get("state");
  for (const fixed of [
    "",
    "tenant=red",
    "tenant=blue&tag=first",
    "tenant=blue&tag=second&tag=first",
  ])
    await assert.rejects(
      f.client.completeLogin(redirectURI + "?" + fixed + "&state=" + state),
      failsWith(ErrCallbackMismatch),
    );
  const result = await f.client.completeLogin(registered + "&code=one-use-code&state=" + state);
  assert.equal(result.tokens.claims.sub, "user-123");
});

test("browser PKCE state nonce signed ID token userinfo refresh and revoke", async () => {
  const f = fixture(),
    url = await f.begin();
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.match(url.searchParams.get("code_challenge"), /^[\w-]{43}$/);
  const result = await f.complete();
  assert.equal(result.claims.sub, "user-123");
  assert.ok(result.refreshToken);
  await assert.rejects(f.complete(), failsWith(ErrTransactionMissing));
  assert.equal((await f.client.userInfo(result)).sub, result.claims.sub);
  const refreshed = await f.client.refresh(result);
  assert.equal(refreshed.claims.sub, result.claims.sub);
  await assert.rejects(f.client.refresh(result), failsWith(ErrRefreshAlreadyUsed));
  await f.client.revoke(refreshed);
});

test("token deadlines retain request start across slow exchanges and signing-key verification", async (t) => {
  for (const flow of ["login", "mini", "refresh"]) {
    for (const delays of [
      { response: 0, keys: 0 },
      { response: 9000, keys: 0 },
      { response: 0, keys: 9000 },
      { response: 9000, keys: 9000 },
      { response: 61000, keys: 9000 },
      { response: 9000, keys: 9000, verification: 9000 },
    ]) {
      await t.test(
        `${flow} response ${delays.response} keys ${delays.keys} verification ${delays.verification ?? 0}`,
        async () => {
          let f;
          const crypto = webCryptoAdapter(webcrypto);

          f = fixture({
            ...crypto,
            /** 在令牌响应后推进验证进度 */
            async verifyRS256(...args) {
              f.advance(delays.verification ?? 0);
              return crypto.verifyRS256(...args);
            },
          });
          let nonce, transaction, original;
          let client = f.client;

          if (flow === "mini") {
            transaction = await client.beginMiniLogin("connection", "platform-code");
            nonce = f.getMini().nonce;
          } else {
            nonce = (await f.begin()).searchParams.get("nonce");
            if (flow === "refresh") {
              original = await f.complete();
              client = new Client(f.config);
              nonce = undefined;
            }
          }
          let requestedAt;

          f.setResponse((request) => {
            if (request.url.endsWith("/keys")) f.advance(delays.keys);
            if (!request.url.endsWith("/oauth/token")) return;
            requestedAt = f.config.now();
            const response = json({ ...f.token(nonce), expires_in: 60 });
            f.advance(delays.response);
            return response;
          });
          const result =
            flow === "mini"
              ? (await client.pollMiniLogin(transaction.transactionID)).tokens
              : flow === "refresh"
                ? await client.refresh(original)
                : await f.complete();
          assert.equal(result.expiresAt, requestedAt + 60000);
          assert.equal(
            result.expiresAt - f.config.now(),
            60000 - delays.response - (delays.verification ?? 0),
          );

          assert.deepEqual(
            f.calls
              .slice(flow === "mini" ? -3 : -2)
              .map((request) => new URL(request.url).pathname),
            flow === "mini"
              ? ["/keys", "/native/v1/result", "/oauth/token"]
              : ["/keys", "/oauth/token"],
          );
          assert.equal(result.claims.sub, "user-123");
          if (flow === "refresh") assert.notEqual(result.refreshToken, original.refreshToken);
        },
      );
    }
  }
});
test("browser transactions survive SDK recreation in the same tab", async () => {
  const storage = sharedSessionStorage()().storage;
  const f = fixture();
  const transactions = new BrowserTransactions(storage, undefined, f.config.now);
  const first = new Client({ ...f.config, transactions }),
    url = new URL(await first.beginLogin());
  const tx = JSON.parse(JSON.parse(storage.getItem(storage.key(0))).value);
  assert.equal(tx.state, url.searchParams.get("state"));

  // 用原始的 S256 质询和随机数回应交换
  const recreated = new Client({
    ...f.config,
    transactions,
    /** 在签名存储的 nonce 之前，先验证原始凭证 */
    transport: async (request) => {
      if (!request.url.endsWith("/oauth/token")) return f.config.transport(request);
      const form = new URLSearchParams(request.body);
      assert.equal(
        base64url(sha(form.get("code_verifier"))),
        url.searchParams.get("code_challenge"),
      );
      return json(f.token(tx.nonce));
    },
  });

  const { tokens: result } = await recreated.completeLogin(
    redirectURI + "?code=one&state=" + tx.state,
  );
  assert.equal(result.claims.sub, "user-123");
  assert.equal(storage.length, 0);
});
test("wrong state callback origin duplicates issuer and expired requests fail", async () => {
  for (const [scenario, expected] of [
    ["state", ErrTransactionMissing],
    ["origin", ErrCallbackMismatch],
    ["duplicates", ErrCallbackInvalid],
    ["issuer", ErrIssuerMismatch],
    ["expired", ErrTransactionMissing],
  ]) {
    const f = fixture(),
      url = await f.begin(),
      state = url.searchParams.get("state");
    let callback = redirectURI + "?code=code&state=" + state;
    if (scenario === "state") callback = redirectURI + "?code=code&state=" + "x".repeat(43);
    if (scenario === "origin") callback = "https://evil.example/callback?code=code&state=" + state;
    if (scenario === "duplicates") callback += "&code=second";
    if (scenario === "issuer") callback += "&iss=https://evil.example";
    if (scenario === "expired") f.advance(601000);
    await assert.rejects(f.client.completeLogin(callback), failsWith(expected));

    assert.equal(f.calls.filter((c) => c.url.endsWith("/oauth/token")).length, 0);
  }
});
test("OAuth error consumes only login transaction and keeps descriptions out of public output", async () => {
  const f = fixture();
  await f.begin();
  const callback = f.callback({
    error: "access_denied",
    error_description: "DO_NOT_LOG",
  });

  await assert.rejects(f.client.completeLogin(callback), (error) => {
    assert.ok(error instanceof AuthorisationError);
    assert.ok(error.is(ErrAuthorisationDenied));
    assert.equal(error.code, "access_denied");
    assert.equal(error.description, "DO_NOT_LOG");
    for (const output of [String(error), JSON.stringify(error), inspect(error)])
      assert.ok(!output.includes("DO_NOT_LOG"));
    return true;
  });
  await assert.rejects(f.complete(), failsWith(ErrTransactionMissing));
});
test("bad ID token signature algorithms headers nonce issuer audience time and at_hash fail closed", async () => {
  const cases = [
    [ErrIDTokenInvalid, (f) => f.setBadSignature()],
    [ErrIDTokenInvalid, (f) => f.setHeader({ alg: "none" })],
    [ErrIDTokenInvalid, (f) => f.setHeader({ alg: "HS256" })],
    [ErrIDTokenInvalid, (f) => f.setHeader({ jku: "https://evil.example/keys" })],
    [ErrIDTokenInvalid, (f) => f.setHeader({ crit: ["evil"] })],
    [ErrIDTokenClaimsInvalid, (f) => f.setClaims({ nonce: "wrong" })],
    [ErrIDTokenClaimsInvalid, (f) => f.setClaims({ iss: "https://evil.example" })],
    [ErrIDTokenClaimsInvalid, (f) => f.setClaims({ aud: "another-client" })],
    [ErrIDTokenClaimsInvalid, (f) => f.setClaims({ aud: ["client", "other"] })],
    [ErrIDTokenClaimsInvalid, (f) => f.setClaims({ aud: ["client", "other"], azp: "client" })],
    [ErrIDTokenClaimsInvalid, (f) => f.setClaims({ azp: "other" })],

    [ErrIDTokenClaimsInvalid, (f) => f.setClaims({ exp: Math.floor(Date.now() / 1000) - 100 })],
    [ErrIDTokenNotYetValid, (f) => f.setClaims({ iat: Math.floor(Date.now() / 1000) + 100 })],
    [ErrIDTokenClaimsInvalid, (f) => f.setClaims({ exp: "not-a-number" })],
    [ErrIDTokenClaimsInvalid, (f) => f.setClaims({ sub: "" })],
    [ErrAccessTokenHashMismatch, (f) => f.setClaims({ at_hash: "wrong" })],
    [ErrIDTokenNotYetValid, (f) => f.setClaims({ nbf: Math.floor(Date.now() / 1000) + 100 })],
  ];

  // 验证每次故障都不会使外部端点闲置
  for (const [expected, change] of cases) {
    const f = fixture();
    await f.begin();
    change(f);
    await assert.rejects(f.complete(), failsWith(expected));
    assert.equal(
      f.calls.some((c) => c.url.startsWith("https://evil.example")),
      false,
    );
  }
});

test("a shared ID token requires every additional recipient to be explicitly trusted", async () => {
  const trustedAudiences = ["companion"];
  const f = fixture(undefined, { trustedAudiences });
  trustedAudiences[0] = "changed";
  await f.begin();
  f.setClaims({ aud: ["companion", "client"], azp: "client" });
  assert.deepEqual((await f.complete()).claims.aud, ["companion", "client"]);

  await f.begin();
  f.setClaims({ aud: ["companion", "client", "changed"], azp: "client" });
  await assert.rejects(f.complete(), failsWith(ErrIDTokenClaimsInvalid));
});

test("an access token that cannot be hashed fails within the ID token error contract", async () => {
  const f = fixture();
  const url = await f.begin();
  const token = f.token(url.searchParams.get("nonce"));
  f.setResponse((request) =>
    request.url.endsWith("/oauth/token") ? json({ ...token, access_token: "\ud800" }) : undefined,
  );
  await assert.rejects(f.complete(), failsWith(ErrIDTokenInvalid));
});
test("invalid JavaScript client identifiers return the configuration fault", () => {
  const { config } = fixture();
  for (const clientID of [7, {}, [], null, undefined, ""]) {
    assert.throws(
      () => new Client({ ...config, clientID }),
      (err) =>
        failsWith(ErrClientIDInvalid)(err) &&
        err.context.operation === "client.configure" &&
        err.context.resourceID === "clientID",
    );
  }
});

test("login retains the fixed routing parameters of its discovered authorisation endpoint", async () => {
  const f = fixture();
  const fixed = "?tenant=west%20region&tenant=east";
  f.setDiscovery({ authorization_endpoint: issuer + "/authorize" + fixed });
  const address = await f.begin();
  assert.ok(address.search.startsWith(fixed + "&"));
  assert.deepEqual(address.searchParams.getAll("tenant"), ["west region", "east"]);
  assert.ok(address.searchParams.get("state"));
});

test("discovery honours absolute expiry and the precedence of max-age", async () => {
  const f = fixture();
  const doc = await f.client.discover();
  const date = new Date(f.advance(900000)).toUTCString();
  let headers = { date, expires: date },
    reads = 0;
  f.setResponse(() => {
    reads++;
    return { ...json(doc), headers };
  });
  await f.client.discover();
  await f.client.discover();
  assert.equal(reads, 2);

  // 不可能的未来日期不得扩展缓存的发现文档
  headers = { date, expires: "Sun, 31 Feb 2092 00:00:00 GMT" };
  await f.client.discover();
  await f.client.discover();
  assert.equal(reads, 4);
  headers = { date, expires: date, "cache-control": "max-age=60" };
  await f.client.discover();
  await f.client.discover();
  assert.equal(reads, 5);
});

test("discovery shares active reads and refreshes metadata under the issuer cache policy", async () => {
  const f = fixture();
  const base = await f.client.discover();
  f.advance(900000);
  let policy = "no-store",
    age = "0",
    uri = issuer + "/keys-first",
    reads = 0;
  f.setResponse(() => {
    reads++;
    return {
      ...json({ ...base, jwks_uri: uri }),
      headers: { "cache-control": policy, age },
    };
  });
  const first = await Promise.all([f.client.discover(), f.client.discover()]);
  assert.deepEqual(
    first.map((doc) => doc.jwks_uri),
    [uri, uri],
  );
  assert.equal(reads, 1);

  uri = issuer + "/keys-next";
  policy = "max-age=60";
  age = "58";
  assert.equal((await f.client.discover()).jwks_uri, uri);
  f.advance(1999);
  await f.client.discover();
  assert.equal(reads, 2);
  f.advance(1);
  await f.client.discover();
  assert.equal(reads, 3);
});

test("discovery exact issuer and credential endpoint pinning", async () => {
  for (const [change, expected] of [
    [{ issuer: issuer + "/" }, ErrIssuerMismatch],
    [{ token_endpoint: "https://evil.example/token" }, ErrEndpointUntrusted],
    [{ jwks_uri: "http://id.example.test/keys" }, ErrURLUnsafe],
    [{ authorization_endpoint: issuer + "/authorize?st%61te=fixed" }, ErrEndpointUntrusted],
    [{ authorization_endpoint: issuer + "/authorize?tenant=%GG" }, ErrEndpointUntrusted],
    [{ authorization_endpoint: issuer + "/authorize?tenant=one#" }, ErrEndpointUntrusted],
  ]) {
    const f = fixture();
    f.setDiscovery(change);
    await assert.rejects(f.begin(), failsWith(expected));
  }

  // 将配置解析与发现的地址验证分开进行校验
  const base = fixture().config;
  for (const [bad, expected] of [
    ["http://public.example", ErrURLUnsafe],
    ["https://id.example.test/path", ErrIssuerInvalid],
    ["https://user:pass@id.example.test", ErrURLUnsafe],
  ])
    assert.throws(
      () => new Client({ ...base, issuer: bad, allowLocalHTTP: true }),
      failsWith(expected),
    );

  assert.doesNotThrow(
    () =>
      new Client({
        ...base,
        issuer: "http://localhost:8080",
        redirectURI: "http://127.0.0.1:4002/callback",
        allowLocalHTTP: true,
      }),
  );
});
test("JWK private keys small keys duplicate kid and invalid exponent are rejected", async () => {
  for (const keysReturned of [
    [null, publicKey],
    [{ ...publicKey, kid: undefined }],
    [{ ...publicKey, n: undefined }],
    [{ ...publicKey, e: 65537 }],
    [{ ...publicKey, e: "!" }],
    [{ ...publicKey, key_ops: "verify" }],
    [{ ...publicKey, d: "private" }],
    [{ ...publicKey, n: base64url(new Uint8Array(128).fill(255)) }],

    [
      publicKey,
      {
        ...publicKey,
        kid: "overlap",
        n: base64url(new Uint8Array(1025).fill(255)),
      },
    ],
    [{ ...publicKey, e: base64url(Uint8Array.of(128, 0, 0, 1)) }],
    [publicKey, publicKey],
    [{ ...publicKey, e: "Ag" }],
  ]) {
    const f = fixture();
    await f.begin();
    f.setKeys(keysReturned);
    await assert.rejects(f.complete(), failsWith(ErrJWKSInvalid));
  }
});
test("supported overlap keys may have a modulus of 2049 or 8192 bits", async () => {
  const f = fixture();
  await f.begin();
  const extra = [2049, 8192].map((bits) => {
    const n = new Uint8Array(Math.ceil(bits / 8));
    n[0] = 1 << ((bits - 1) % 8);
    n[n.length - 1] = 1;
    return { ...publicKey, kid: String(bits), n: base64url(n) };
  });
  f.setKeys([publicKey, ...extra]);
  assert.equal((await f.complete()).claims.sub, "user-123");
});
test("unknown kid refreshes are throttled and new advertised key is accepted later", async () => {
  const f = fixture();
  await f.begin();
  await f.complete();
  f.setHeader({ kid: "rotated" });
  for (let i = 0; i < 4; i++) {
    await f.begin();
    await assert.rejects(f.complete(), failsWith(ErrSigningKeyUnknown));
  }
  assert.equal(f.calls.filter((c) => c.url.endsWith("/keys")).length, 1);
  f.advance(11000);
  f.setKeys([{ ...publicKey, kid: "rotated" }]);
  await f.begin();
  assert.equal((await f.complete()).claims.sub, "user-123");
  assert.equal(f.calls.filter((c) => c.url.endsWith("/keys")).length, 2);
});
test("userinfo and refreshed ID token must belong to original subject", async () => {
  const f = fixture();
  await f.begin();
  const result = await f.complete();
  f.setUserinfoSubject("other");
  await assert.rejects(f.client.userInfo(result), failsWith(ErrSubjectMismatch));
  f.setRefreshSubject("other");
  await assert.rejects(f.client.refresh(result), failsWith(ErrSubjectMismatch));
});
test("logout and login state are isolated and logout callback is one-use", async () => {
  const registered = "https://app.example.test/logged-out?tenant=blue";
  const f = fixture(),
    loginURL = await f.begin(),
    result = await f.complete(),
    uri = new URL(await f.client.beginLogout(result, registered));
  const state = uri.searchParams.get("state");
  assert.notEqual(state, loginURL.searchParams.get("state"));
  await assert.rejects(
    f.client.completeLogin(redirectURI + "?code=code&state=" + state),
    failsWith(ErrTransactionMissing),
  );
  await f.client.completeLogout(registered + "&state=" + state);

  await assert.rejects(
    f.client.completeLogout(registered + "&state=" + state),
    failsWith(ErrTransactionMissing),
  );
  const again = new URL(await f.client.beginLogout(result, registered));
  await assert.rejects(
    f.client.completeLogout(
      "https://app.example.test/logged-out?state=" + again.searchParams.get("state"),
    ),
    failsWith(ErrCallbackMismatch),
  );
});
test("logout reports an issuer refusal and consumes the bound callback once", async () => {
  const f = fixture();
  await f.begin();
  const callback = new URL("https://app.example.test/logged-out");
  const started = new URL(await f.client.beginLogout(await f.complete(), callback.href));
  callback.searchParams.set("state", started.searchParams.get("state"));
  callback.searchParams.set("error", "access_denied");
  await assert.rejects(
    f.client.completeLogout(callback.href),
    (failure) =>
      failure instanceof AuthorisationError &&
      failure.is(ErrAuthorisationDenied) &&
      failure.context.operation === "logout.complete",
  );
  await assert.rejects(f.client.completeLogout(callback.href), failsWith(ErrTransactionMissing));
});
test("mini PKCE polling consumes result once and keeps proof private", async () => {
  const f = fixture(undefined, { redirectURI: redirectURI + "?tenant=blue" }),
    start = await f.client.beginMiniLogin("connection", "platform-code", [
      "openid",
      "offline_access",
    ]);
  assert.equal(start.interactionURI, undefined);
  assert.equal(start.verifier, undefined);
  assert.equal(start.handle, undefined);
  f.getMini().pending = 1;
  assert.deepEqual(await f.client.pollMiniLogin(start.transactionID), {
    status: "pending",
  });
  const result = await f.client.pollMiniLogin(start.transactionID);
  assert.equal(result.status, "complete");
  assert.equal(result.tokens.claims.sub, "user-123");
  await assert.rejects(
    f.client.pollMiniLogin(start.transactionID),
    failsWith(ErrTransactionMissing),
  );
});
test("mini mismatched state denial cancellation and expiration", async () => {
  for (const [scenario, expected] of [
    ["state", ErrResultMismatch],
    ["denied", ErrAuthorisationDenied],
    ["cancel", ErrTransactionMissing],
    ["expired", ErrTransactionMissing],
  ]) {
    const f = fixture(),
      start = await f.client.beginMiniLogin("connection", "platform-code");
    if (scenario === "state") f.getMini().wrongState = true;
    if (scenario === "denied") f.getMini().denied = true;
    if (scenario === "cancel") await f.client.cancelMiniLogin(start.transactionID);
    if (scenario === "expired") f.advance(601000);
    await assert.rejects(f.client.pollMiniLogin(start.transactionID), failsWith(expected));
    assert.equal(
      f.calls.some((c) => c.url.endsWith("/oauth/token")),
      false,
    );
  }
});
test("mini simultaneous polls are rejected locally", async () => {
  const f = fixture(),
    start = await f.client.beginMiniLogin("connection", "platform-code"),
    first = f.client.pollMiniLogin(start.transactionID);
  await assert.rejects(f.client.pollMiniLogin(start.transactionID), failsWith(ErrTransactionBusy));
  assert.equal((await first).status, "complete");
});
test("forgetting native transactions is local, allows expired cleanup and checks ownership", async () => {
  const f = fixture(),
    start = await f.client.beginMiniLogin("connection", "platform-code");
  const calls = f.calls.length;
  const other = new Client({ ...f.config, clientID: "other" });
  await assert.rejects(
    other.forgetMiniLogin(start.transactionID),
    failsWith(ErrTransactionInvalid),
  );
  assert.ok(await f.store.read("mini:" + start.transactionID));
  f.advance(601000);
  await f.client.forgetMiniLogin(start.transactionID);
  await f.client.forgetMiniLogin(start.transactionID); // 幂等局部清理
  assert.equal(f.calls.length, calls);
  assert.equal(await f.store.read("mini:" + start.transactionID), undefined);
  await assert.rejects(
    f.client.pollMiniLogin(start.transactionID),
    failsWith(ErrTransactionMissing),
  );
  const g = fixture(),
    active = await g.client.beginMiniLogin("connection", "platform-code");

  const polling = g.client.pollMiniLogin(active.transactionID);
  await assert.rejects(
    g.client.forgetMiniLogin(active.transactionID),
    failsWith(ErrTransactionBusy),
  );
  await polling;
});
test("secure random failures have no weak fallback", async () => {
  for (const random of [
    async () => new Uint8Array(2),
    async () => {
      throw new Error("bad-platform-secret");
    },
  ]) {
    const f = fixture({ ...webCryptoAdapter(webcrypto), randomBytes: random });
    await assert.rejects(
      f.begin(),
      (e) => e instanceof SdkError && e.is(ErrSecureRandomUnavailable),
    );
  }
  await assert.rejects(wechatRandomBytes({})(32), failsWith(ErrSecureRandomUnavailable));
  const wx = {
    /** 返回随机值 */
    getRandomValues({ length, success }) {
      const bytes = randomBytes(length);
      success({ randomValues: Uint8Array.from(bytes).buffer });
    },
  };

  assert.equal((await wechatRandomBytes(wx)(32)).length, 32);
});
test("pure JS mini verification matches WebCrypto for SHA-256 and RSA signatures", async () => {
  const mini = miniCryptoAdapter(async (length) => new Uint8Array(randomBytes(length)));
  const message = new TextEncoder().encode("Cerunite mini verification");
  assert.deepEqual(Buffer.from(await mini.sha256(message)), sha(message));
  const signature = sign("RSA-SHA256", message, keys.privateKey);
  assert.equal(await mini.verifyRS256(publicKey, message, signature), true);
  signature[0] ^= 1;
  assert.equal(await mini.verifyRS256(publicKey, message, signature), false);
  const f = fixture(mini);
  await f.begin();
  assert.equal((await f.complete()).claims.sub, "user-123");
});
test("fetch transport omits cookies refuses redirect and bounds response bytes", async () => {
  const seen = [],
    transport = fetchTransport(async (url, options) => {
      seen.push(options);
      return new Response('{"ok":true}', { status: 200 });
    });
  assert.equal((await transport({ url: issuer, method: "GET", headers: {} })).status, 200);
  assert.equal(seen[0].credentials, "omit");
  assert.equal(seen[0].redirect, "error");
  assert.equal(seen[0].cache, "no-store");
  const huge = fetchTransport(async () => new Response("x".repeat(1048577)));
  await assert.rejects(
    huge({ url: issuer, method: "GET", headers: {} }),
    failsWith(ErrResponseTooLarge),
  );
});

test("CommonJS build loads its mini entry and performs actual verification", async () => {
  const require = createRequire(import.meta.url),
    core = require("../dist/cjs/index.js"),
    mini = require("../dist/cjs/mini.js");
  assert.equal(typeof core.Client, "function");
  const crypto = mini.miniCryptoAdapter(async (n) => new Uint8Array(randomBytes(n)));
  const message = new Uint8Array([1, 2, 3]);
  assert.equal(
    await crypto.verifyRS256(publicKey, message, sign("RSA-SHA256", message, keys.privateKey)),
    true,
  );
});

const frontReceiver = "https://app.example.test/front?mode=logout";
/** 提供前端 URL 测试数据 */
function frontURL(sid, changes = {}) {
  const url = new URL(frontReceiver);
  url.searchParams.set("iss", issuer);
  url.searchParams.set("sid", sid);
  for (const [key, value] of Object.entries(changes)) url.searchParams.set(key, value);
  return url.href;
}
/** 提供会话测试数据 */
async function sessionFixture() {
  const f = fixture(undefined, { frontchannelLogoutURI: frontReceiver });
  f.setClaims({ sid: "verified-session" });
  await f.begin();
  const tokens = await f.complete();
  return { f, tokens };
}
test("front-channel is bound to the configured receiver and exact issuer", async () => {
  const { f } = await sessionFixture();
  assert.equal(f.client.frontchannelLogoutRequest(frontURL("known")).sid, "known");
  for (const bad of [
    frontURL("known", { iss: "https://evil.example.test" }),
    frontURL("known", { mode: "other" }),
    frontURL("known") + "&iss=" + encodeURIComponent(issuer),
    frontURL("known") + "&sid=duplicate",
    frontURL("known") + "#",
    frontURL("known").replace("/front?", "/callback?"),
    frontURL("known").replace("app.example.test", "evil.example.test"),
  ])
    assert.throws(
      () => f.client.frontchannelLogoutRequest(bad),
      failsWith(ErrFrontchannelRequestInvalid),
    );

  for (const uri of [
    "https://evil.example.test/front",
    frontReceiver + "#",
    frontReceiver + "&sid=x",
  ]) {
    assert.throws(
      () => new Client({ ...f.config, frontchannelLogoutURI: uri }),
      failsWith(ErrFrontchannelURIInvalid),
    );
  }
});
test("browser logout clears only a known sid across tabs and rejects old callbacks", async () => {
  const { f, tokens } = await sessionFixture();
  const view = sharedSessionStorage();
  let cleared = 0;
  const first = new BrowserSessions(f.client, {
    ...view(),
    now: f.config.now,
    /** 统计发送到第一个标签页的注销通知数量 */
    onLogout: () => cleared++,
  });
  const second = new BrowserSessions(f.client, {
    ...view(),
    now: f.config.now,
  });
  const frameView = view(),
    frame = new BrowserSessions(f.client, { ...frameView, now: f.config.now });

  // 为每个标签页分配一个独立的验证会话
  first.accept(tokens);
  f.setClaims({ sid: "other-device" });
  await f.begin();
  const other = await f.complete();
  second.accept(other);
  assert.ok(Object.isFrozen(tokens));
  assert.ok(Object.isFrozen(tokens.claims));
  assert.throws(() => {
    tokens.claims.sid = "forged";
  }, TypeError);
  assert.throws(() => first.accept({ ...tokens }), failsWith(ErrSessionTokensUnverified));

  // 忽略未签名的对会话的请求，因为该应用从未接受过此类请求
  const size = frameView.storage.length;
  for (let i = 0; i < 1100; i++)
    assert.equal(frame.handleFrontchannel(frontURL("unknown-" + i)), false);
  assert.equal(frameView.storage.length, size, "unsigned unknown sessions filled storage");

  // 仅终止匹配的会话，并在之后拒绝其令牌
  assert.equal(frame.handleFrontchannel(frontURL("verified-session")), true);
  await Promise.resolve();
  assert.equal(first.tokens, undefined);
  assert.equal(cleared, 1);
  assert.equal(second.tokens, other);
  assert.throws(() => first.accept(tokens), failsWith(ErrSessionLoggedOut));
  assert.equal(frame.handleFrontchannel(frontURL("verified-session")), true);
  await Promise.resolve();
  assert.equal(cleared, 1);

  const stored = [...Array(frameView.storage.length)].map((_, index) =>
    frameView.storage.getItem(frameView.storage.key(index)),
  );
  assert.ok(stored.every((value) => !value.includes(tokens.accessToken)));
  first.close();
  second.close();
  frame.close();
});
test("logout wins an in-flight refresh; local cleanup does not claim OP logout", async () => {
  const { f, tokens } = await sessionFixture();
  const view = sharedSessionStorage()();
  const session = new BrowserSessions(f.client, { ...view, now: f.config.now });
  session.accept(tokens);
  let release, entered;
  const reached = new Promise((resolve) => {
    entered = resolve;
  });
  f.setResponse(async (request) => {
    if (!request.url.endsWith("/oauth/token")) return undefined;
    entered();
    await new Promise((resolve) => {
      release = resolve;
    });
    return json(f.token(undefined));
  });

  // 在令牌交换仍在进行时执行注销操作
  const refreshing = session.refresh();
  await reached;
  session.handleFrontchannel(frontURL("verified-session"));
  release();
  await assert.rejects(refreshing, failsWith(ErrSessionChanged, ErrSessionLoggedOut));
  assert.equal(session.tokens, undefined);
  session.close();

  // 在完全本地清理后，再次接受相同的令牌
  const next = await sessionFixture(),
    local = new BrowserSessions(next.f.client, {
      ...sharedSessionStorage()(),
      now: next.f.config.now,
    });
  local.accept(next.tokens);
  local.clear();
  assert.equal(local.tokens, undefined);
  local.accept(next.tokens);
  assert.equal(local.tokens, next.tokens, "local cleanup was falsely treated as OP logout");
  local.close();
});
test("browser sessions distinguish lost authorisation from temporary transport failures", async () => {
  for (const [status, code, retained] of [
    [503, "temporarily_unavailable", true],
    [503, "invalid_grant", false],
    [429, undefined, false],
    [400, "invalid_grant", false],
    [401, "invalid_grant", false],
  ]) {
    const { f, tokens } = await sessionFixture();
    const session = new BrowserSessions(f.client, {
      ...sharedSessionStorage()(),
      now: f.config.now,
    });
    session.accept(tokens);

    let exchanges = 0;
    f.setResponse((request) => {
      if (!request.url.endsWith("/oauth/token")) return undefined;
      exchanges++;
      return {
        status,
        body: JSON.stringify({
          error: code,
          error_description: "private backend details",
        }),
      };
    });

    await assert.rejects(
      session.refresh(),
      (error) =>
        error.as(RequestError)?.status === status && !JSON.stringify(error).includes("private"),
    );

    assert.equal(!!session.tokens, retained);
    if (retained) {
      f.setResponse(undefined);
      assert.equal((await session.refresh()).claims.sub, tokens.claims.sub);
    } else {
      await assert.rejects(session.refresh(), failsWith(ErrSessionMissing));
      await assert.rejects(
        f.client.refresh(tokens),
        failsWith(status === 400 || status === 401 ? ErrRefreshAlreadyUsed : ErrRefreshUncertain),
      );
      assert.equal(exchanges, 1, "terminal refresh credential was replayed");
    }

    session.close();
  }

  // 当发生 bearer rejection 时，会清除所属会话，但保留其安全协议类别
  const { f, tokens } = await sessionFixture();
  const session = new BrowserSessions(f.client, {
    ...sharedSessionStorage()(),
    now: f.config.now,
  });
  session.accept(tokens);
  f.setResponse((request) =>
    request.url.endsWith("/userinfo")
      ? { status: 401, body: JSON.stringify({ error: "invalid_token" }) }
      : undefined,
  );

  await assert.rejects(
    session.userInfo(),
    (error) =>
      error instanceof RequestError && error.status === 401 && error.code === "invalid_token",
  );
  assert.equal(session.tokens, undefined);
  session.close();

  const error = new RequestError(
    400,
    JSON.stringify({
      error: "<private arbitrary text>",
      error_description: "secret",
    }),
  );
  assert.equal(error.code, undefined);
  assert.equal(error.message, "request failed");
});

test("browser logout fails closed on storage loss and expires old selectors", async () => {
  const { f, tokens } = await sessionFixture(),
    view = sharedSessionStorage()();
  const session = new BrowserSessions(f.client, { ...view, now: f.config.now });
  session.accept(tokens);
  session.handleFrontchannel(frontURL("verified-session"));
  assert.throws(() => session.accept(tokens), failsWith(ErrSessionLoggedOut));
  f.advance(2 * 60 * 60 * 1000 + 1);
  await f.begin();
  const fresh = await f.complete();
  session.accept(fresh);
  view.storage.setItem = () => {
    throw new Error("quota contains private details");
  };
  assert.throws(
    () => session.handleFrontchannel(frontURL("verified-session")),
    (error) => error instanceof SdkError && error.is(ErrLogoutStateUnavailable),
  );
  assert.equal(session.tokens, undefined);
  assert.throws(() => session.accept(fresh), failsWith(ErrLogoutStateUnavailable));
  session.close();
});

test("URL client identifiers require an authorisation response issuer", async () => {
  for (const suffix of ["", "&iss=https://wrong.example"]) {
    const f = fixture(undefined, {
      clientID: "https://client.example/metadata",
    });
    const destination = await f.begin();
    const callback =
      redirectURI + "?code=code&state=" + destination.searchParams.get("state") + suffix;
    await assert.rejects(f.client.completeLogin(callback), failsWith(ErrIssuerMismatch));
    assert.equal(f.calls.filter((call) => call.url.endsWith("/oauth/token")).length, 0);
  }
});

test("refresh retries after discovery failure without consuming the credential", async () => {
  const f = fixture();
  await f.begin();
  const tokens = await f.complete();
  const client = new Client(f.config);
  f.setResponse((request) =>
    request.url.endsWith("openid-configuration") ? { status: 503, body: "{}" } : undefined,
  );
  await assert.rejects(
    client.refresh(tokens),
    (error) => error instanceof RequestError && error.status === 503,
  );
  f.setResponse(undefined);
  assert.equal((await client.refresh(tokens)).claims.sub, tokens.claims.sub);
});

test("a temporary refresh rejection leaves the credential usable for a later attempt", async () => {
  const f = fixture();
  await f.begin();
  const tokens = await f.complete();
  f.setResponse((request) =>
    request.url.endsWith("/oauth/token")
      ? { status: 429, body: '{"error":"temporarily_unavailable"}' }
      : undefined,
  );
  await assert.rejects(
    f.client.refresh(tokens),
    (error) => error instanceof RequestError && error.status === 429,
  );

  f.setResponse(undefined);
  const result = await f.client.refresh(tokens);
  assert.equal(result.claims.sub, tokens.claims.sub);
  await assert.rejects(
    f.client.refresh(tokens),
    (error) => error instanceof SdkError && error.is(ErrRefreshAlreadyUsed),
  );
});

test("an uncertain refresh result retains its cause and is never silently retried", async () => {
  const f = fixture();
  await f.begin();
  const tokens = await f.complete();
  const cause = new Error("private refresh credential");
  f.setResponse((request) => {
    if (request.url.endsWith("/oauth/token")) throw cause;
  });
  await assert.rejects(f.client.refresh(tokens), (error) => {
    assert.ok(error instanceof SdkError && error.is(ErrRefreshUncertain));
    assert.ok(error.is(ErrNetworkError));
    assert.equal(error.cause.cause, cause);
    assert.ok(!JSON.stringify(error).includes("private"));
    return true;
  });
  f.setResponse(undefined);
  const count = f.calls.length;
  await assert.rejects(
    f.client.refresh({ ...tokens }),
    (error) => error instanceof SdkError && error.is(ErrRefreshUncertain),
  );

  assert.equal(f.calls.length, count);
});

test("a long-lived client continues rotating beyond the bounded recent-credential cache", async () => {
  const f = fixture();
  await f.begin();
  const first = await f.complete();
  let tokens = first;
  for (let index = 0; index < 1005; index++) tokens = await f.client.refresh(tokens);
  assert.equal(tokens.claims.sub, first.claims.sub);
  await assert.rejects(
    f.client.refresh(first),
    (error) => error instanceof SdkError && error.is(ErrRefreshAlreadyUsed),
  );
});

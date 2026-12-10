import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { setImmediate as turn } from "node:timers/promises";
import {
  BrowserSessions,
  ErrNetworkError,
  ErrRefreshAlreadyUsed,
  ErrRefreshUncertain,
  ErrSessionTokensUnverified,
  ErrSessionMissing,
  ErrSubjectMismatch,
  RequestError,
  SdkError,
  webCryptoAdapter,
} from "../dist/index.js";
import { failsWith, fixture, json, sharedSessionStorage } from "./helpers/issuer.mjs";

/** 统计由测试数据签发方接收到的令牌请求数量 */
function exchanges(f) {
  return f.calls.filter((call) => call.url.endsWith("/oauth/token")).length;
}

/** 创建一个登录接口，其凭据摘要结果可以等待测试验证 */
async function digestFixture() {
  const base = webCryptoAdapter(webcrypto);
  let digests = 0;
  const f = fixture({
    ...base,
    /** 统计每个已完成的摘要 */
    async sha256(message) {
      const digest = await base.sha256(message);
      digests++;
      return digest;
    },
  });
  await f.begin();
  const tokens = await f.complete();

  /** 等待直到后续的刷新调用计算出它们的凭据摘要 */
  async function joined(calls) {
    const target = digests + calls;
    while (digests < target) await turn();
    await turn();
  }
  return { f, tokens, joined };
}

/** 在测试释放之前，保留令牌响应 */
function heldExchange(f, respond) {
  let release, entered;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  const released = new Promise((resolve) => {
    release = resolve;
  });
  f.setResponse(async (request) => {
    if (!request.url.endsWith("/oauth/token")) return undefined;
    entered();
    await released;
    return respond();
  });
  return { started, release };
}

/** 创建已验证的登录信息和浏览器会话，该会话会统计注销次数 */
async function sessionFixture(claims = {}) {
  const f = fixture(undefined, {
    frontchannelLogoutURI: "https://app.example.test/front",
  });
  f.setClaims({ ...claims, sid: "shared-session" });
  await f.begin();
  const tokens = await f.complete();
  const reasons = [];
  const session = new BrowserSessions(f.client, {
    ...sharedSessionStorage()(),
    now: f.config.now,
    /** 记录会话结束的原因 */
    onLogout: (reason) => reasons.push(reason),
  });
  session.accept(tokens);
  return { f, tokens, session, reasons };
}

test("a bearer response accepts the registered scheme in mixed case", async () => {
  const f = fixture();
  const request = await f.begin();
  f.setResponse((call) =>
    call.url.endsWith("/oauth/token")
      ? json({
          ...f.token(request.searchParams.get("nonce")),
          token_type: "bEaReR",
        })
      : undefined,
  );
  assert.equal((await f.complete()).claims.sub, "user-123");
});

test("refresh without an ID token continues the same identity and its original expiry", async () => {
  const { f, tokens, session } = await sessionFixture({
    amr: ["pwd"],
    address: { locality: "Cambridge" },
  });
  try {
    assert.ok(Object.isFrozen(tokens.claims.amr));
    assert.ok(Object.isFrozen(tokens.claims.address));
    f.advance(800000);
    f.setResponse((call) =>
      call.url.endsWith("/oauth/token")
        ? json({
            access_token: "renewed-access",
            token_type: "bearer",
            expires_in: 300,
          })
        : undefined,
    );

    const renewed = await session.refresh();
    assert.equal(renewed.idToken, tokens.idToken);
    assert.equal(renewed.claims, tokens.claims);
    assert.equal(renewed.refreshToken, tokens.refreshToken);
    assert.equal(renewed.accessToken, "renewed-access");
    assert.equal(f.client.isVerifiedTokenSet(renewed), true);
    assert.throws(() => session.accept(renewed), failsWith(ErrSessionTokensUnverified));
    assert.ok((await session.refresh()).expiresAt > f.config.now());
  } finally {
    session.close();
  }
});

test("refresh without an ID token restores signed identity and checks the new profile subject", async () => {
  const f = fixture();
  f.setClaims({ amr: ["pwd"] });
  await f.begin();
  const login = await f.complete();
  const restored = JSON.parse(JSON.stringify(login));
  f.advance(800000);
  f.setResponse((call) =>
    call.url.endsWith("/oauth/token")
      ? json({
          access_token: "renewed-access",
          refresh_token: "renewed-refresh",
          token_type: "Bearer",
          expires_in: 300,
        })
      : undefined,
  );

  f.setUserinfoSubject("different-account");
  let failure;
  await assert.rejects(f.client.refresh(restored), (error) => {
    failure = error;
    return error.is(ErrSubjectMismatch);
  });

  f.setUserinfoSubject(login.claims.sub);
  const renewed = await failure.retry();
  assert.equal(renewed.idToken, login.idToken);
  assert.equal(renewed.claims.exp, login.claims.exp);
  assert.ok(Object.isFrozen(renewed.claims.amr));
  assert.equal(renewed.refreshToken, "renewed-refresh");
  assert.equal(exchanges(f), 2);
});

test("concurrent refreshes of one credential share a single exchange and result", async () => {
  const { f, tokens, joined } = await digestFixture();
  const before = exchanges(f);
  const held = heldExchange(f, () => json(f.token(undefined)));

  const first = f.client.refresh(tokens);
  await held.started;
  const joining = joined(3);
  const second = f.client.refresh(tokens),
    copy = f.client.refresh({ ...tokens });
  const mismatch = assert.rejects(
    f.client.refresh({
      ...tokens,
      claims: { ...tokens.claims, sub: "other-account" },
    }),
    failsWith(ErrSubjectMismatch),
  );
  await joining;
  held.release();
  const results = await Promise.all([first, second, copy]);
  await mismatch;

  assert.equal(exchanges(f) - before, 1);
  assert.equal(results[1], results[0]);
  assert.equal(results[2], results[0]);
  assert.notEqual(results[0].refreshToken, tokens.refreshToken);
  await assert.rejects(f.client.refresh(tokens), failsWith(ErrRefreshAlreadyUsed));
});

test("concurrent refreshes share the same failure without another exchange", async () => {
  const { f, tokens, joined } = await digestFixture();
  const before = exchanges(f);
  const held = heldExchange(f, () => ({
    status: 429,
    body: '{"error":"temporarily_unavailable"}',
  }));

  const first = f.client.refresh(tokens);
  await held.started;
  const joining = joined(1);
  const second = f.client.refresh(tokens);
  await joining;
  held.release();
  const [one, two] = await Promise.allSettled([first, second]);

  assert.equal(exchanges(f) - before, 1);
  assert.equal(one.reason, two.reason);
  assert.equal(one.reason.as(RequestError).status, 429);
  f.setResponse(undefined);
  assert.equal((await f.client.refresh(tokens)).claims.sub, tokens.claims.sub);
});

test("a rejection that is not explicitly temporary reports an uncertain credential at once", async () => {
  for (const [status, body] of [
    [500, '{"error":"temporarily_unavailable"}'],
    [502, "{}"],
    [504, "{}"],
    [400, "{}"],
    [429, "{}"],
    [503, "<html></html>"],
    [503, '{"error":"temporarily_unavailable"'],
  ]) {
    const f = fixture();
    await f.begin();
    const tokens = await f.complete();
    f.setResponse((request) =>
      request.url.endsWith("/oauth/token") ? { status, body } : undefined,
    );

    await assert.rejects(f.client.refresh(tokens), (error) => {
      assert.ok(error instanceof SdkError && error.is(ErrRefreshUncertain));
      assert.equal(error.as(RequestError).status, status);
      assert.equal(error.context.operation, "token.refresh");
      return true;
    });
    const count = exchanges(f);
    await assert.rejects(f.client.refresh(tokens), failsWith(ErrRefreshUncertain));
    assert.equal(exchanges(f), count);
  }
});

test("concurrent session refreshes share one rotation and accept its result once", async () => {
  const { f, session, tokens } = await sessionFixture();
  const before = exchanges(f);
  const held = heldExchange(f, () => json(f.token(undefined)));

  const first = session.refresh();
  await held.started;
  const second = session.refresh(),
    third = session.refresh();
  held.release();
  const results = await Promise.all([first, second, third]);

  assert.equal(exchanges(f) - before, 1);
  assert.ok(results.every((result) => result === results[0]));
  assert.equal(session.tokens, results[0]);
  assert.notEqual(session.tokens, tokens);
  f.setResponse(undefined);
  assert.notEqual(await session.refresh(), results[0]);
  session.close();
});

test("profile reads share renewal when the access credential reaches its deadline", async () => {
  const { f, session, tokens, reasons } = await sessionFixture();
  try {
    f.advance(tokens.expiresAt - f.config.now());
    const before = exchanges(f);
    const held = heldExchange(f, () => json(f.token(undefined)));
    const first = session.userInfo();
    await held.started;
    const second = session.userInfo();
    held.release();
    const profiles = await Promise.all([first, second]);
    assert.ok(profiles.every((profile) => profile.sub === tokens.claims.sub));
    assert.equal(exchanges(f) - before, 1);
    assert.notEqual(session.tokens, tokens);
    assert.deepEqual(reasons, []);
  } finally {
    session.close();
  }
});

test("a session whose credential became unusable ends and reports it", async () => {
  for (const failure of ["network", 500, 503]) {
    const { f, session, tokens, reasons } = await sessionFixture();
    f.setResponse((request) => {
      if (!request.url.endsWith("/oauth/token")) return undefined;
      if (failure === "network") throw new Error("connection reset");
      return { status: failure, body: "{}" };
    });

    await assert.rejects(session.refresh(), (error) => {
      assert.ok(error.is(ErrRefreshUncertain));
      assert.equal(error.is(ErrNetworkError), failure === "network");
      return true;
    });
    assert.equal(session.tokens, undefined);
    assert.deepEqual(reasons, ["local"]);
    await assert.rejects(session.refresh(), failsWith(ErrSessionMissing));
    await assert.rejects(f.client.refresh(tokens), failsWith(ErrRefreshUncertain));
    session.close();
  }
});

test("an explicitly temporary rejection keeps the session for a later refresh", async () => {
  for (const status of [400, 429, 503]) {
    const { f, session, tokens, reasons } = await sessionFixture();
    f.setResponse((request) =>
      request.url.endsWith("/oauth/token")
        ? { status, body: '{"error":"temporarily_unavailable"}' }
        : undefined,
    );
    await assert.rejects(session.refresh(), (error) => error.as(RequestError)?.status === status);

    assert.equal(session.tokens, tokens);
    assert.deepEqual(reasons, []);
    f.setResponse(undefined);
    assert.equal((await session.refresh()).claims.sub, tokens.claims.sub);
    session.close();
  }
});

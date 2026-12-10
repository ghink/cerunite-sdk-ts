import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BrowserSessions,
  Client,
  ErrIDTokenClaimsInvalid,
  ErrIDTokenExpired,
  ErrIDTokenNotYetValid,
  ErrInputInvalid,
  SdkError,
  TokenVerificationError,
} from "../dist/index.js";
import { failsWith, fixture, sharedSessionStorage } from "./helpers/issuer.mjs";

/** 返回测试数据中的时钟时间，以整个 Unix 秒为单位 */
function seconds(f) {
  return Math.floor(f.config.now() / 1000);
}

/** 完成一个登录操作，该登录的 ID 令牌携带给定的声明 */
async function loginWith(claims, config = {}) {
  const f = fixture(undefined, config);
  await f.begin();
  f.setClaims(claims(seconds(f)));
  return f.complete();
}

test("token times outside the default tolerance have their own categories", async () => {
  const cases = [
    [(now) => ({ iat: now + 61, exp: now + 661 }), ErrIDTokenNotYetValid],
    [(now) => ({ nbf: now + 61 }), ErrIDTokenNotYetValid],
    [(now) => ({ iat: now - 700, exp: now - 61 }), ErrIDTokenExpired],
  ];

  for (const [claims, fault] of cases) {
    await assert.rejects(loginWith(claims), (error) => {
      assert.ok(error instanceof TokenVerificationError);
      assert.ok(error.is(fault));
      assert.ok(!error.is(ErrIDTokenClaimsInvalid));
      assert.equal(error.fault.key, fault.key);
      return true;
    });
  }
  for (const claims of [
    (now) => ({ iat: now + 60, exp: now + 660 }),
    (now) => ({ nbf: now + 60 }),
    (now) => ({ iat: now - 700, exp: now - 59 }),
  ])
    assert.equal((await loginWith(claims)).claims.sub, "user-123");
});

test("malformed time claims remain invalid claims", async () => {
  for (const claims of [
    () => ({ exp: "not-a-number" }),
    () => ({ iat: null }),
    (now) => ({ iat: now, exp: now }),
    () => ({ nbf: "soon" }),
  ])
    await assert.rejects(loginWith(claims), failsWith(ErrIDTokenClaimsInvalid));
});

test("a configured tolerance admits a device clock that runs behind the issuer", async () => {
  /** 在设备发出请求的两分钟前，作为签发方发出一个令牌 */
  const behind = (now) => ({ iat: now + 120, exp: now + 720 });
  await assert.rejects(loginWith(behind), failsWith(ErrIDTokenNotYetValid));
  const tokens = await loginWith(behind, { clockToleranceSeconds: 180 });
  assert.equal(tokens.claims.sub, "user-123");

  const strict = { clockToleranceSeconds: 0 };
  await assert.rejects(
    loginWith((now) => ({ iat: now + 1, exp: now + 601 }), strict),
    failsWith(ErrIDTokenNotYetValid),
  );
  await assert.rejects(
    loginWith((now) => ({ iat: now - 600, exp: now }), strict),
    failsWith(ErrIDTokenExpired),
  );
});

test("the tolerance must be a whole number of seconds from 0 to 300", () => {
  const base = fixture().config;
  for (const value of [-1, 301, 1.5, NaN, "60", null]) {
    assert.throws(
      () => new Client({ ...base, clockToleranceSeconds: value }),
      (error) =>
        error instanceof SdkError &&
        error.is(ErrInputInvalid) &&
        error.context.operation === "client.configure" &&
        error.context.resourceID === "clockToleranceSeconds",
    );
  }
  for (const value of [0, 60, 300, undefined])
    assert.ok(new Client({ ...base, clockToleranceSeconds: value }));
});

test("browser sessions accept tokens within the client's configured tolerance", async () => {
  const f = fixture(undefined, { clockToleranceSeconds: 180 });
  f.setClaims({ sid: "tolerant-session" });
  await f.begin();
  const tokens = await f.complete();
  assert.equal(f.client.sessionContext.clockToleranceSeconds, 180);

  // 让令牌的到期时间比配置的容忍度短
  f.advance(600000 + 120000);
  const session = new BrowserSessions(f.client, {
    ...sharedSessionStorage()(),
    now: f.config.now,
  });
  assert.equal(session.accept(tokens), tokens);
  session.close();
});

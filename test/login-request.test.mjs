import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ErrAuthenticationAgeExceeded,
  ErrInputInvalid,
  ErrScopeInvalid,
  SdkError,
  TokenVerificationError,
} from "../dist/index.js";
import { fixture } from "./helpers/issuer.mjs";

/** 返回测试数据中的时钟时间，以整个 Unix 秒为单位 */
function seconds(f) {
  return Math.floor(f.config.now() / 1000);
}

test("login requests carry prompt, hint, languages and maximum age", async () => {
  const f = fixture();
  const url = await f.begin({
    prompt: "none",
    loginHint: "person@example.test",
    uiLocales: ["zh-CN", "en"],
    maxAge: 300,
  });

  assert.equal(url.searchParams.get("prompt"), "none");
  assert.equal(url.searchParams.get("login_hint"), "person@example.test");
  assert.equal(url.searchParams.get("ui_locales"), "zh-CN en");
  assert.equal(url.searchParams.get("max_age"), "300");
  assert.equal(url.searchParams.get("scope"), "openid profile offline_access");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
});

test("a login without options sends only the required request parameters", async () => {
  const f = fixture();
  const url = new URL(await f.client.beginLogin());
  assert.equal(url.searchParams.get("scope"), "openid profile");
  for (const name of ["prompt", "login_hint", "ui_locales", "max_age"])
    assert.equal(url.searchParams.has(name), false);
  for (const prompt of ["login", "consent", "select_account"]) {
    const address = new URL(await f.client.beginLogin({ prompt }));
    assert.equal(address.searchParams.get("prompt"), prompt);
  }
});

test("application state stays local and returns with the completed login", async () => {
  const f = fixture();
  const appState = JSON.stringify({ returnTo: "/orders/42?tab=open" });
  const url = await f.begin({ appState });
  assert.ok(!decodeURIComponent(url.href).includes("orders"));

  const completion = await f.client.completeLogin(f.callback());
  assert.equal(completion.appState, appState);
  assert.ok(Object.isFrozen(completion));
  assert.ok(f.client.isVerifiedTokenSet(completion.tokens));
  assert.equal(completion.tokens.claims.sub, "user-123");

  await f.begin();
  const plain = await f.client.completeLogin(f.callback());
  assert.equal(plain.appState, undefined);
});

test("invalid login options are rejected before any request or stored transaction", async () => {
  const f = fixture();
  const cases = [
    [{ prompt: "silent" }, "prompt"],
    [{ loginHint: "" }, "loginHint"],
    [{ loginHint: "first\nsecond" }, "loginHint"],
    [{ loginHint: "x".repeat(321) }, "loginHint"],
    [{ uiLocales: [] }, "uiLocales"],
    [{ uiLocales: ["en", "en"] }, "uiLocales"],
    [{ uiLocales: ["not a tag"] }, "uiLocales"],
    [{ uiLocales: "en" }, "uiLocales"],
    [{ maxAge: -1 }, "maxAge"],
    [{ maxAge: 1.5 }, "maxAge"],
    [{ maxAge: "60" }, "maxAge"],
    [{ appState: 5 }, "appState"],
    [{ appState: "x".repeat(4097) }, "appState"],
    [["openid", "profile"], "options"],
    [null, "options"],
  ];

  for (const [options, name] of cases) {
    await assert.rejects(f.client.beginLogin(options), (error) => {
      assert.ok(error instanceof SdkError && error.is(ErrInputInvalid));
      assert.equal(error.context.operation, "login.begin");
      assert.equal(error.context.resourceID, name);
      return true;
    });
  }
  await assert.rejects(
    f.client.beginLogin({ scopes: ["profile"] }),
    (error) => error instanceof SdkError && error.is(ErrScopeInvalid),
  );
  assert.equal(f.calls.length, 0);
  assert.equal(await f.store.read("login:" + "a".repeat(43)), undefined);
});

test("a maximum age accepts a recent authentication and rejects an older or absent one", async () => {
  for (const [maxAge, offset, accepted] of [
    [300, -10, true],
    [300, -360, true],
    [300, -361, false],
    [300, undefined, false],
    [0, 5, true],
    [0, -61, false],
  ]) {
    const f = fixture();
    await f.begin({ maxAge });
    const started = seconds(f);
    f.advance(120000);
    f.setClaims(offset === undefined ? {} : { auth_time: started + offset });

    if (accepted) {
      const tokens = await f.complete();
      assert.equal(tokens.claims.auth_time, started + offset);
      continue;
    }
    await assert.rejects(f.complete(), (error) => {
      assert.ok(error instanceof TokenVerificationError);
      assert.ok(error.is(ErrAuthenticationAgeExceeded));
      return true;
    });
  }
});

test("a login without a maximum age does not require an authentication time", async () => {
  const f = fixture();
  await f.begin();
  const tokens = await f.complete();
  assert.equal(tokens.claims.auth_time, undefined);
});

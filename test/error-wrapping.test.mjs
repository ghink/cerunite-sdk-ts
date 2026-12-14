import { test } from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import * as esm from "../dist/index.js";
import {
  recoveryFixture,
  interruptVerification,
  restoreVerification,
  recoveryStorage,
} from "./helpers/token-recovery.mjs";
import { fixture, sharedSessionStorage } from "./helpers/issuer.mjs";

const entries = [
  "../dist/index.js",
  "../dist/cjs/index.js",
  "../dist/native/index.mjs",
  "../dist/native/index.js",
];
const builds = await Promise.all(
  entries.map(async (entry) => {
    const imported = await import(entry);
    return { entry, sdk: imported.default ?? imported };
  }),
);
const api = await Promise.all(
  ["../dist/api.js", "../dist/cjs/api.js"].map(async (entry) => {
    const imported = await import(entry);
    return { entry, sdk: imported.default ?? imported };
  }),
);

/** 创建带有私有响应体的签发方拒绝 */
function rejection(sdk, status = 429) {
  const body = { error: "invalid_grant", error_description: "private-detail" };
  return new sdk.RequestError(status, JSON.stringify(body));
}

for (const { entry, sdk } of builds) {
  test(`a wrapped request rejection stays a request rejection in ${entry}`, () => {
    const original = rejection(sdk);
    const wrapped = original
      .withContext({ operation: "token.refresh" })
      .withResourceID("session-1");

    assert.ok(wrapped instanceof sdk.RequestError);
    assert.equal(wrapped.name, "RequestError");
    assert.equal(wrapped.status, 429);
    assert.equal(wrapped.code, "invalid_grant");
    assert.ok(wrapped.is(sdk.ErrRateLimited));
    assert.equal(wrapped.cause.cause, original);
    assert.deepEqual(wrapped.toJSON(), {
      name: "RequestError",
      key: "rate_limited",
      message: "rate limited",
      operation: "token.refresh",
      resource_id: "session-1",
      status: 429,
      code: "invalid_grant",
      retry_after: undefined,
    });
    for (const output of [String(wrapped), JSON.stringify(wrapped), inspect(wrapped)])
      assert.ok(!output.includes("private-detail"));
  });

  test(`an authorisation error keeps its code and private details when wrapped in ${entry}`, () => {
    const original = new sdk.AuthorisationError({
      code: "login_required",
      description: "sign in again",
      appState: "/orders",
    });
    const wrapped = original.withContext({ operation: "application.resume" });

    assert.ok(wrapped instanceof sdk.AuthorisationError);
    assert.equal(wrapped.code, "login_required");
    assert.equal(wrapped.description, "sign in again");
    assert.equal(wrapped.appState, "/orders");
    assert.equal(wrapped.context.operation, "application.resume");
    assert.ok(wrapped.is(sdk.ErrLoginRequired));
    assert.equal(wrapped.cause, original);
  });

  test(`error chains expose their request rejection to every build from ${entry}`, () => {
    const original = rejection(sdk, 503);
    const outer = new sdk.SdkError(sdk.ErrRefreshUncertain, {}, original);
    assert.equal(outer.as(sdk.RequestError), original);
    assert.equal(outer.as(sdk.SdkError), outer);
    assert.equal(outer.as(sdk.AuthorisationError), undefined);
    assert.equal(sdk.errorAs(new Error("plain"), sdk.SdkError), undefined);
    assert.equal(sdk.errorAs({ name: "RequestError", status: 503 }, sdk.RequestError), undefined);

    for (const { sdk: other } of builds) {
      assert.equal(other.errorAs(outer, other.RequestError), original);
      assert.equal(outer.as(other.RequestError)?.status, 503);
      assert.equal(other.errorAs(outer, other.TokenVerificationError), undefined);
    }
  });

  test(`a wrapped verification failure keeps its recovery in ${entry}`, async () => {
    const { client, state, login } = recoveryFixture(sdk.Client);
    const original = await login();
    interruptVerification(state);
    const failure = await client.refresh(original).then(assert.fail, (error) => error);
    const wrapped = failure.withContext({ operation: "application.refresh" });

    assert.ok(wrapped instanceof sdk.TokenVerificationError);
    assert.equal(wrapped.context.operation, "application.refresh");
    assert.ok(wrapped.is(sdk.ErrRequestFailed));
    assert.equal(wrapped.as(sdk.RequestError)?.status, 503);
    restoreVerification(state);
    const result = await wrapped.retry();
    assert.equal(result.claims.sub, original.claims.sub);
    assert.equal(state.exchanges, 2);
  });
}

for (const { entry, sdk } of api) {
  test(`a wrapped API rejection keeps its response metadata in ${entry}`, () => {
    const original = new sdk.ApiError(sdk.ErrApiRejected, {
      status: 409,
      code: 409,
      errorKey: "revision_conflict",
      publicMessage: "changed elsewhere",
      retryAfter: 3,
    });
    const wrapped = original.withResourceID("settings");

    assert.ok(wrapped instanceof sdk.ApiError);
    assert.equal(wrapped.status, 409);
    assert.equal(wrapped.errorKey, "revision_conflict");
    assert.equal(wrapped.retryAfter, 3);
    assert.equal(wrapped.context.resourceID, "settings");
    const fields = JSON.parse(JSON.stringify(wrapped));
    assert.equal(fields.resource_id, "settings");
    assert.equal(fields.error_key, "revision_conflict");
    assert.equal(fields.public_message, "changed elsewhere");
    assert.equal(fields.retry_after, 3);
    assert.ok(Object.keys(fields).every((name) => !/[A-Z]/.test(name)));
    const outer = new sdk.SdkError(sdk.ErrNetworkError, {}, wrapped);
    assert.equal(outer.as(sdk.ApiError), wrapped);
    assert.equal(esm.errorAs(outer, esm.RequestError), undefined);
  });
}

test("a browser session ends when a wrapped refresh rejection reports a lost grant", async () => {
  const f = fixture(undefined, {
    frontchannelLogoutURI: "https://app.example.test/front",
  });
  f.setClaims({ sid: "wrapped-session" });
  await f.begin();
  const tokens = await f.complete();
  const refresh = f.client.refresh.bind(f.client);
  /** 在每次刷新失败时添加应用上下文 */
  f.client.refresh = (value) =>
    refresh(value).catch((error) => {
      throw error.withContext({ operation: "application.refresh" });
    });

  const session = new esm.BrowserSessions(f.client, {
    ...sharedSessionStorage()(),
    now: f.config.now,
  });
  session.accept(tokens);
  f.setResponse((request) =>
    request.url.endsWith("/oauth/token")
      ? { status: 400, body: JSON.stringify({ error: "invalid_grant" }) }
      : undefined,
  );

  await assert.rejects(session.refresh(), (error) => {
    assert.equal(error.context.operation, "application.refresh");
    assert.equal(error.as(esm.RequestError)?.code, "invalid_grant");
    return true;
  });
  assert.equal(session.tokens, undefined);
  session.close();
});

test("a browser session recognises rejections raised by a client from another build", async () => {
  const cjs = builds[1].sdk;
  const { client, state, login } = recoveryFixture(cjs.Client);
  const tokens = await login();
  const session = new esm.BrowserSessions(client, {
    ...recoveryStorage(),
    /** 读取测试数据的时间戳 */
    now: () => state.now,
  });
  session.accept(tokens);

  // 保留由其他构建产生的待处理验证，并对其进行重试
  interruptVerification(state);
  await assert.rejects(session.refresh(), (error) => {
    assert.ok(!(error instanceof esm.TokenVerificationError));
    assert.ok(esm.errorAs(error, esm.TokenVerificationError));
    return true;
  });
  restoreVerification(state);
  const renewed = await session.refresh();
  assert.equal(state.exchanges, 2);
  assert.equal(session.tokens, renewed);
  session.close();
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import {
  recoveryFixture,
  interruptVerification,
  restoreVerification,
} from "./helpers/token-recovery.mjs";

const entries = [
  "../dist/index.js",
  "../dist/cjs/index.js",
  "../dist/mini.js",
  "../dist/cjs/mini.js",
  "../dist/native/index.mjs",
  "../dist/native/index.js",
  "../dist/api.js",
  "../dist/cjs/api.js",
];
const builds = await Promise.all(
  entries.map(async (entry) => {
    const imported = await import(entry);
    return { entry, sdk: imported.default ?? imported };
  }),
);

for (const { entry, sdk } of builds) {
  test(`exported error categories are immutable and unique in ${entry}`, () => {
    const faults = Object.entries(sdk).filter(([, value]) => value instanceof sdk.SdkFault);
    assert.ok(faults.length > 0);
    const keys = new Set();

    for (const [name, fault] of faults) {
      assert.ok(Object.isFrozen(fault), name);
      assert.ok(!keys.has(fault.key), fault.key);
      keys.add(fault.key);
      assert.match(fault.message, /^[a-z0-9]+(?: [a-z0-9]+)*$/, name);
      const cause = new Error("private detail");
      const original = new sdk.SdkError(fault, {}, cause);
      const wrapped = original.withContext({ operation: "verify" });
      assert.ok(wrapped.is(fault), name);
      assert.equal(wrapped.cause, original);
      assert.equal(original.cause, cause);
    }
  });

  test(`stable categories match every SDK build from ${entry}`, () => {
    for (const { sdk: other } of builds) {
      const cause = new Error("private-upstream-detail");
      const inner = new other.SdkError(other.ErrNetworkError, {}, cause);
      const failure = new sdk.SdkError(sdk.ErrRefreshUncertain, {}, inner)
        .withContext({ operation: "refresh.verification" })
        .withResourceID("account-1");

      assert.ok(failure.is(other.ErrRefreshUncertain));
      assert.ok(failure.is(sdk.ErrNetworkError));
      assert.ok(failure.is(other.ErrNetworkError));
      assert.ok(!failure.is(other.ErrClientIDInvalid));
      assert.equal(inner.cause, cause);
      assert.equal(failure.context.resourceID, "account-1");

      const terminal = new sdk.SdkError(sdk.ErrRefreshUncertain, {}, other.ErrRateLimited);
      assert.ok(terminal.is(sdk.ErrRateLimited));
      assert.ok(failure.is(new other.SdkFault("network_error", "different public wording")));

      // 保持公共诊断与外部构建的私有原因相互独立
      for (const output of [String(failure), JSON.stringify(failure), inspect(failure)]) {
        assert.ok(!output.includes("private-upstream-detail"));
      }
    }
  });
}

test("cross-build API subclasses retain categories through SDK wrappers", () => {
  const [first, second] = builds.slice(-2).map((build) => build.sdk);
  const cause = new first.ApiError(first.ErrApiNetwork, { status: 503 });
  const wrapped = new second.SdkError(second.ErrRefreshUncertain, {}, cause);
  assert.ok(wrapped.is(second.ErrApiNetwork));
  assert.ok(cause.withContext({ operation: "profile.read" }).is(second.ErrApiNetwork));
  assert.equal(cause.status, 503);
  assert.ok(!cause.is(second.ErrApiInput));

  for (const sdk of [first, second]) {
    const failure = new sdk.ApiError(sdk.ErrApiResponse);
    for (const key of [
      "errorCode",
      "errorKey",
      "code",
      "publicMessage",
      "retryAfter",
      "validation",
    ]) {
      assert.ok(Object.hasOwn(failure, key), key);
      assert.equal(failure[key], undefined);
    }
  }
});

test("cross-build matching stops cycles and ignores unbranded lookalikes", () => {
  const first = builds[0].sdk;
  const second = builds[1].sdk;
  const inner = new second.SdkError(second.ErrNetworkError);
  const outer = new first.SdkError(first.ErrRefreshUncertain, {}, inner);
  Object.defineProperty(inner, "cause", {
    /** 创建跨越独立加载的 SDK 错误的循环 */
    get: () => outer,
  });
  assert.ok(outer.is(first.ErrNetworkError));
  assert.ok(!outer.is(second.ErrClientIDInvalid));
  assert.ok(!outer.is({ key: "network_error", name: "SdkFault" }));

  const lookalike = {
    name: "SdkError",
    fault: second.ErrClientIDInvalid,
    cause: second.ErrClientIDInvalid,
  };
  assert.ok(!new first.SdkError(first.ErrNetworkError, {}, lookalike).is(first.ErrClientIDInvalid));
  assert.ok(
    !new first.SdkError(first.ErrNetworkError, {}, { key: "invalid_client" }).is(
      first.ErrClientIDInvalid,
    ),
  );
});

for (const { entry, sdk } of builds.filter((build) => build.sdk.Client)) {
  test(`post-exchange recovery preserves foreign-build matching from ${entry}`, async () => {
    const { client, state, login } = recoveryFixture(sdk.Client);
    const original = await login();
    interruptVerification(state);
    let pending;
    await assert.rejects(client.refresh(original), (error) => {
      pending = error;
      for (const { sdk: other } of builds) {
        assert.ok(error.is(other.ErrRequestFailed));
        assert.ok(
          new other.SdkError(other.ErrTokenVerificationPending, {}, error).is(
            other.ErrRequestFailed,
          ),
        );
      }
      return true;
    });
    restoreVerification(state);
    const result = await pending.retry();
    assert.equal(result.claims.sub, original.claims.sub);
    assert.equal(state.exchanges, 2);
  });
}

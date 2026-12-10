import { test } from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import {
  SdkError,
  ErrNetworkError,
  ErrRefreshUncertain,
  RequestError,
  ErrRateLimited,
} from "../dist/index.js";
import { ApiError, ErrApiNetwork, ErrApiRejected, CeruniteAPI } from "../dist/api.js";

test("SDK categories preserve nested causes and sanitise public context", () => {
  const cause = new Error("token=private-secret");
  const original = new SdkError(ErrNetworkError, { operation: "issuer.request" }, cause);
  const failure = new SdkError(ErrRefreshUncertain, {}, original)
    .withContext({ operation: "token.refresh" })
    .withResourceID("operation-123");
  assert.ok(failure.is(ErrNetworkError));
  assert.ok(failure.is(ErrRefreshUncertain));
  assert.equal(original.cause, cause);
  assert.equal(failure.context.operation, "token.refresh");
  assert.equal(failure.context.resourceID, "operation-123");
  assert.equal(
    failure.withContext({ operation: "https://private/token" }).context.operation,
    undefined,
  );

  for (const output of [String(failure), JSON.stringify(failure), inspect(failure)])
    assert.ok(!output.includes("private-secret"));
  assert.ok(Object.isFrozen(ErrNetworkError));
  const request = new RequestError(429, '{"error_description":"private-secret"}');
  assert.ok(request.is(ErrRateLimited));
  assert.equal(request.status, 429);
  assert.ok(!JSON.stringify(request).includes("private-secret"));
});

test("API transport failures preserve private causes with stable matching", async () => {
  const cause = new Error("url=https://user:private-secret@id.test");
  const api = new CeruniteAPI({
    baseURL: "https://id.test",
    /** 每次请求都会因上游错误原因失败 */
    fetch: async () => {
      throw cause;
    },
  });

  await assert.rejects(api.request("/account/profile"), (error) => {
    assert.ok(error instanceof ApiError && error.is(ErrApiNetwork));
    assert.equal(error.cause, cause);
    const enriched = error.withContext({ operation: "profile.read" }).withResourceID("account-123");
    assert.equal(enriched.cause.cause, error);
    assert.ok(enriched.is(ErrApiNetwork));
    for (const output of [String(enriched), JSON.stringify(enriched), inspect(enriched)])
      assert.ok(!output.includes("private-secret"));
    return true;
  });
});

test("API reauthentication uses a stable bounded error key", async () => {
  for (const key of [
    "reauthentication_required",
    "passkey_reauthentication_required",
    "private invalid key",
  ]) {
    const api = new CeruniteAPI({
      baseURL: "https://id.test",
      /** 拒绝所有包含被测试错误键的请求 */
      fetch: async () =>
        new Response(
          JSON.stringify({
            code: 403,
            msg: "verification required",
            error_key: key,
            data: null,
          }),
          { status: 403 },
        ),
    });

    await assert.rejects(api.request("/account/profile"), (error) => {
      assert.ok(error instanceof ApiError && error.is(ErrApiRejected));
      assert.equal(error.errorKey, key.includes(" ") ? undefined : key);
      assert.equal(error.withContext({ operation: "profile.update" }).errorKey, error.errorKey);
      return true;
    });
  }
});

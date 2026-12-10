import { test } from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import * as esm from "../dist/index.js";
import { failsWith, fixture } from "./helpers/issuer.mjs";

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
const categories = [
  ["access_denied", "ErrAuthorisationDenied"],
  ["login_required", "ErrLoginRequired"],
  ["interaction_required", "ErrInteractionRequired"],
  ["consent_required", "ErrConsentRequired"],
  ["account_selection_required", "ErrAccountSelectionRequired"],
  ["invalid_scope", "ErrAuthorisationFailed"],
  ["request_uri_not_supported", "ErrAuthorisationFailed"],
  ["server_error", "ErrAuthorisationFailed"],
  ["temporarily_unavailable", "ErrAuthorisationFailed"],
];

/** 统计由测试数据签发方接收到的令牌请求数量 */
function exchanges(f) {
  return f.calls.filter((call) => call.url.endsWith("/oauth/token")).length;
}

for (const { entry, sdk } of builds) {
  test(`callback errors keep their OAuth code and category in ${entry}`, async () => {
    for (const [code, sentinel] of categories) {
      const f = fixture(undefined, {}, sdk.Client);
      await f.begin();
      const callback = f.callback({ error: code });

      await assert.rejects(f.client.completeLogin(callback), (error) => {
        assert.ok(error instanceof sdk.AuthorisationError);
        assert.equal(error.name, "AuthorisationError");
        assert.equal(error.code, code);
        assert.equal(error.context.operation, "login.complete");
        assert.ok(error.is(sdk[sentinel]));
        assert.ok(error.is(esm[sentinel]));
        assert.equal(error.is(esm.ErrAuthorisationDenied), code === "access_denied");
        return true;
      });
      assert.equal(exchanges(f), 0);
      await assert.rejects(f.complete(), failsWith(esm.ErrTransactionMissing));
    }
  });
}

test("a silent login that needs interaction returns the application state with its error", async () => {
  const f = fixture();
  await f.begin({ prompt: "none", appState: "/reports" });
  const callback = f.callback({
    error: "login_required",
    error_description: "End-User authentication is required",
  });

  await assert.rejects(f.client.completeLogin(callback), (error) => {
    assert.ok(error instanceof esm.AuthorisationError);
    assert.ok(error.is(esm.ErrLoginRequired));
    assert.equal(error.appState, "/reports");
    assert.equal(error.description, "End-User authentication is required");
    return true;
  });

  // 继续采用交互式登录方式，并保持相同的状态
  await f.begin({ appState: "/reports" });
  const completion = await f.client.completeLogin(f.callback());
  assert.equal(completion.appState, "/reports");
});

test("issuer descriptions are bounded and absent from public error output", async () => {
  const f = fixture();
  const appState = "private-application-state";
  const marker = "issuer-description-marker";
  await f.begin({ appState });
  const description = `${marker}\u0000detail\r\n${"x".repeat(600)}`;
  const callback = f.callback({
    error: "invalid_request",
    error_description: description,
  });

  await assert.rejects(f.client.completeLogin(callback), (error) => {
    assert.equal(error.code, "invalid_request");
    assert.equal(error.description.length, 512);
    assert.ok(error.description.startsWith(`${marker} detail  xxx`));
    assert.deepEqual(JSON.parse(JSON.stringify(error)), {
      name: "AuthorisationError",
      key: "authorisation_failed",
      message: "authorisation failed",
      operation: "login.complete",
      code: "invalid_request",
    });
    for (const output of [String(error), JSON.stringify(error), inspect(error)]) {
      assert.ok(!output.includes(marker));
      assert.ok(!output.includes(appState));
    }
    return true;
  });
});

test("a malformed error code never falls through to a code exchange", async () => {
  for (const code of ["", "<script>alert(1)</script>", "x".repeat(65)]) {
    const f = fixture();
    await f.begin();
    const callback = f.callback({ code: "one-use-code", error: code });

    await assert.rejects(f.client.completeLogin(callback), (error) => {
      assert.ok(error instanceof esm.AuthorisationError);
      assert.ok(error.is(esm.ErrAuthorisationFailed));
      assert.equal(error.code, undefined);
      return true;
    });
    assert.equal(exchanges(f), 0);
  }
});

test("a callback without a code or with repeated error details is invalid", async () => {
  const f = fixture();
  await f.begin();
  const repeated =
    f.callback({ error: "access_denied", error_description: "first" }) +
    "&error_description=second";
  await assert.rejects(f.client.completeLogin(repeated), (error) =>
    error.is(esm.ErrCallbackInvalid),
  );

  // 被拒绝的地址使得事务仍然可以被真正的回调处理
  await assert.rejects(f.client.completeLogin(f.callback({})), (error) => {
    assert.ok(error.is(esm.ErrCallbackInvalid));
    assert.equal(error.context.operation, "login.complete");
    return true;
  });
  assert.equal(exchanges(f), 0);
  await assert.rejects(f.complete(), failsWith(esm.ErrTransactionMissing));
});

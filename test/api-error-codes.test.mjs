import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import * as native from "../dist/native/index.mjs";

const run = promisify(execFile);
const catalogue = JSON.parse(
  readFileSync(new URL("../api-error-codes.json", import.meta.url), "utf8"),
);
const builds = await Promise.all(
  ["../dist/api.js", "../dist/cjs/api.js"].map(async (entry) => {
    const imported = await import(entry);
    return { entry, sdk: imported.default ?? imported };
  }),
);

/** 创建一个客户端，其所有请求都会被给定的信封拒绝 */
function rejecting(sdk, envelope, status = 409) {
  return new sdk.CeruniteAPI({
    baseURL: "https://id.example.test",
    /** 测试包含拒绝信封的答案 */
    fetch: async () =>
      new Response(JSON.stringify({ code: status, data: null, ...envelope }), {
        status,
      }),
  });
}

/** 返回被拒绝的个人资料请求的失败状态 */
async function failure(sdk, envelope, status) {
  const api = rejecting(sdk, envelope, status);
  return api.request("/account/profile").then(assert.fail, (error) => error);
}

for (const { entry, sdk } of builds) {
  test(`API rejections expose the stable failure code in ${entry}`, async () => {
    const error = await failure(sdk, {
      msg: "用户名已被使用",
      error_code: "username_taken",
    });

    assert.ok(error instanceof sdk.ApiError && error.is(sdk.ErrApiRejected));
    assert.equal(error.errorCode, "username_taken");
    assert.equal(error.knownErrorCode, "username_taken");
    assert.equal(error.errorKey, undefined);
    assert.equal(error.toJSON().error_code, "username_taken");
    assert.equal(error.context.operation, "api.request");
  });

  test(`the failure code and recovery key survive wrapping in ${entry}`, async () => {
    const error = await failure(
      sdk,
      {
        error_code: "account_authentication_required",
        error_key: "authentication_required",
      },
      401,
    );
    const wrapped = error.withContext({ operation: "profile.save" }).withResourceID("profile");

    assert.ok(wrapped instanceof sdk.ApiError);
    assert.equal(wrapped.errorCode, "account_authentication_required");
    assert.equal(wrapped.errorKey, "authentication_required");
    assert.equal(wrapped.status, 401);
    assert.equal(wrapped.context.operation, "profile.save");
    const outer = new sdk.SdkError(sdk.ErrNetworkError, {}, wrapped);
    assert.equal(outer.as(sdk.ApiError).errorCode, wrapped.errorCode);
    assert.deepEqual(
      [JSON.parse(JSON.stringify(wrapped)).error_code, wrapped.toJSON().error_key],
      ["account_authentication_required", "authentication_required"],
    );
  });

  test(`unknown and malformed failure codes are handled in ${entry}`, async () => {
    const newer = await failure(sdk, {
      error_code: "code_from_a_newer_server",
    });
    assert.equal(newer.errorCode, "code_from_a_newer_server");
    assert.equal(newer.knownErrorCode, undefined);
    const framework = await failure(sdk, { error_code: "http_405" }, 405);
    assert.equal(framework.errorCode, "http_405");
    assert.equal(framework.knownErrorCode, undefined);

    for (const value of ["Username Taken", "x".repeat(65), "", 404, null, ["a"]]) {
      const error = await failure(sdk, { error_code: value });
      assert.equal(error.errorCode, undefined, JSON.stringify(value));
      assert.equal(error.knownErrorCode, undefined);
    }
    const absent = await failure(sdk, { msg: "conflict" });
    assert.equal(absent.errorCode, undefined);
    assert.equal("error_code" in JSON.parse(JSON.stringify(absent)), false);
  });

  test(`the exported code list matches the repository catalogue in ${entry}`, () => {
    assert.deepEqual(
      [...sdk.apiErrorCodes],
      catalogue.map((item) => item.code),
    );
    assert.ok(sdk.isApiErrorCode("internal_error"));
    assert.ok(!sdk.isApiErrorCode("http_500"));
    assert.ok(!sdk.isApiErrorCode(undefined));
    assert.ok(!sdk.isApiErrorCode("toString"));
  });
}

test("the native bundle carries no browser API client or failure code list", () => {
  for (const name of ["CeruniteAPI", "ApiError", "apiErrorCodes", "isApiErrorCode"])
    assert.equal(native[name], undefined, name);
});

test("the failure code check passes for the repository catalogue without the server", async () => {
  const script = fileURLToPath(new URL("../scripts/api-error-codes.mjs", import.meta.url));
  const env = { ...process.env };
  delete env.CERUNITE_CORE_ROOT;
  const result = await run(process.execPath, [script, "--check"], { env });
  assert.equal(result.stderr, "");
});

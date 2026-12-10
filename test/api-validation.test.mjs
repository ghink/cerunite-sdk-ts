import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { ApiError, CeruniteAPI, ErrApiRejected } from "../dist/api.js";

/** 创建一个包含明确验证元数据和不相关私有内容的签发方响应 */
function validationClient(validation, status = 400, code = status, errorKey = "field_validation") {
  return new CeruniteAPI({
    baseURL: "https://id.example.test",
    /** 返回指定错误，避免保留带凭据的真实请求 */
    fetch: async () =>
      new Response(
        JSON.stringify({
          code,
          error_key: errorKey,
          msg: "Check this field",
          data: { validation, private_body: "private-rejected-value" },
        }),
        { status },
      ),
  });
}

test("configuration errors retain only immutable field bounds through wrapping and serialisation", async () => {
  const expected = {
    field: "access_token_seconds",
    minimum: 60,
    maximum: 3600,
    unit: "number",
  };

  await assert.rejects(
    validationClient({ ...expected, value: "private-rejected-value" }).request(
      "/admin/clients/example",
      { method: "PATCH", body: { access_token_seconds: 1 } },
    ),
    (failure) => {
      assert.ok(failure instanceof ApiError);
      assert.ok(failure.is(ErrApiRejected));
      assert.deepEqual(failure.validation, expected);
      assert.ok(Object.isFrozen(failure.validation));

      const wrapped = failure
        .withContext({ operation: "application.save" })
        .withResourceID("example");
      assert.ok(wrapped.is(ErrApiRejected));
      assert.deepEqual(wrapped.validation, expected);
      assert.deepEqual(wrapped.toJSON().validation, expected);
      assert.equal(JSON.stringify(wrapped).includes("private-rejected-value"), false);
      return true;
    },
  );
});

test("field metadata rejects malformed paths, partial ranges and unsafe numbers", async () => {
  // 拒绝格式错误的元数据，同时不会显示与请求内容无关的响应内容
  const malformed = [
    null,
    [],
    {},

    { field: "" },
    { field: "a".repeat(129) },
    { field: "name..secret" },
    { field: "https://private.example/token" },
    { field: "private\ntext" },

    { field: "name", value: "safe", minimum: 1 },
    { field: "name", minimum: null, maximum: 80, unit: "characters" },
    { field: "name", minimum: 1.5, maximum: 80, unit: "characters" },
    { field: "name", minimum: 100, maximum: 80, unit: "characters" },

    {
      field: "name",
      minimum: 0,
      maximum: Number.MAX_SAFE_INTEGER + 1,
      unit: "characters",
    },
    { field: "name", minimum: 0, maximum: 80, unit: "private-rejected-value" },
  ];

  for (const value of malformed) {
    await assert.rejects(
      validationClient(value).request("/admin/clients/example", {
        method: "PATCH",
      }),
      (failure) => {
        assert.ok(failure.is(ErrApiRejected));
        assert.equal(failure.validation, undefined);
        assert.equal(JSON.stringify(failure).includes("private-rejected-value"), false);
        return true;
      },
    );
  }
});

test("validation metadata requires a consistent client-error classification", async () => {
  for (const [status, code, key] of [
    [500, 500, "field_validation"],
    [400, 409, "field_validation"],
    [400, 400, "other_error"],
  ]) {
    await assert.rejects(
      validationClient({ field: "name" }, status, code, key).request("/admin/clients/example", {
        method: "PATCH",
      }),
      (failure) => {
        assert.equal(failure.validation, undefined);
        return true;
      },
    );
  }

  await assert.rejects(
    validationClient({ field: "message_routes.email.login" }, 409).request("/admin/settings", {
      method: "PATCH",
    }),
    (failure) => {
      assert.deepEqual(failure.validation, {
        field: "message_routes.email.login",
      });
      return true;
    },
  );
});

test("both module builds copy byte constraints without retaining a caller-owned object", () => {
  const common = createRequire(import.meta.url)("../dist/cjs/api.js");
  for (const sdk of [{ ApiError, ErrApiRejected }, common]) {
    const input = {
      field: "code_mail_templates.en.subject",
      minimum: 1,
      maximum: 200,
      unit: "bytes",
    };
    const failure = new sdk.ApiError(sdk.ErrApiRejected, {
      status: 400,
      code: 400,
      errorKey: "field_validation",
      validation: input,
    });

    input.field = "private-rejected-value";
    assert.equal(failure.validation.field, "code_mail_templates.en.subject");
    assert.equal(failure.validation.unit, "bytes");
    assert.ok(failure.withContext({ operation: "settings.save" }).is(ErrApiRejected));
  }
});

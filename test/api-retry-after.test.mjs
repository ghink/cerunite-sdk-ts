import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError, CeruniteAPI, ErrApiRejected } from "../dist/api.js";

/** 创建一名 API 客户端，返回带有一次重试标头的配额响应 */
function limitedClient(header) {
  return new CeruniteAPI({
    baseURL: "https://account.example.test",
    /** 返回配置的配额响应 */
    fetch: async () =>
      new Response(JSON.stringify({ code: 429, msg: "Try again later", data: null }), {
        status: 429,
        headers: {
          "Content-Type": "application/json",
          ...(header === undefined ? {} : { "Retry-After": header }),
        },
      }),
  });
}

test("API errors preserve the server retry delay through context and serialisation", async () => {
  await assert.rejects(limitedClient("125").call("getAuthSession"), (failure) => {
    assert.ok(failure instanceof ApiError);
    assert.ok(failure.is(ErrApiRejected));
    assert.equal(failure.status, 429);
    assert.equal(failure.retryAfter, 125);
    assert.equal(failure.withContext({ operation: "retry.read" }).retryAfter, 125);
    assert.equal(failure.withResourceID("account").toJSON().retry_after, 125);
    return true;
  });
});

test("API retry metadata bounds dates and rejects malformed values", async (t) => {
  t.mock.method(Date, "now", () => Date.UTC(2026, 10, 6, 8, 48, 7));
  const cases = [
    [undefined, undefined],
    ["", undefined],
    ["-1", undefined],
    ["1.5", undefined],
    ["Infinity", undefined],
    ["9".repeat(129), undefined],
    ["0", 0],
    ["9999999999", 86400],
    ["Fri, 06 Nov 2026 08:49:37 GMT", 90],
    ["Friday, 06-Nov-26 08:49:37 GMT", 90],
    ["Fri Nov  6 08:49:37 2026", 90],
    ["Saturday, 06-Nov-55 08:49:37 GMT", 86400],
    ["Sunday, 06-Nov-94 08:49:37 GMT", 0],
    ["Tue, 31 Feb 2026 08:49:37 GMT", undefined],
    ["Fri, 06 Nov 2026 08:49:37 +0800", undefined],
  ];

  for (const [header, expected] of cases) {
    await assert.rejects(limitedClient(header).call("getAuthSession"), (failure) => {
      assert.equal(failure.retryAfter, expected, header);
      return true;
    });
  }
});

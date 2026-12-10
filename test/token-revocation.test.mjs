import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ErrInputInvalid,
  ErrIssuerMismatch,
  ErrNetworkError,
  ErrRateLimited,
  ErrRequestFailed,
  RequestError,
} from "../dist/index.js";
import { failsWith, fixture } from "./helpers/issuer.mjs";

/** 完成登录操作，并返回包含验证后的令牌的测试数据 */
async function loggedIn() {
  const f = fixture();
  await f.begin();
  return { f, tokens: await f.complete() };
}

/** 列出测试数据接收方收到的撤销请求 */
function revocations(f) {
  return f.calls.filter((call) => call.url.endsWith("/revoke"));
}

test("revocation sends the refresh credential, or the access token when none was issued", async () => {
  const { f, tokens } = await loggedIn();
  await f.client.revoke(tokens);
  const [request] = revocations(f);
  const form = new URLSearchParams(request.body);
  assert.equal(form.get("token"), tokens.refreshToken);
  assert.equal(form.get("client_id"), "client");
  assert.equal(request.headers.Accept, "application/json");

  await f.client.revoke({ ...tokens, refreshToken: undefined });
  const second = new URLSearchParams(revocations(f)[1].body);
  assert.equal(second.get("token"), tokens.accessToken);
});

test("a rejected revocation reports its status like every other issuer request", async () => {
  const cases = [
    [429, ErrRateLimited],
    [503, ErrRequestFailed],
    [400, ErrRequestFailed],
    [204, ErrRequestFailed],
  ];

  for (const [status, fault] of cases) {
    const { f, tokens } = await loggedIn();
    const body = JSON.stringify({
      error: "invalid_client",
      error_description: "x",
    });
    f.setResponse((request) =>
      request.url.endsWith("/revoke")
        ? {
            status,
            body: status === 204 ? "" : body,
            headers: { "retry-after": "9" },
          }
        : undefined,
    );

    await assert.rejects(f.client.revoke(tokens), (error) => {
      assert.ok(error instanceof RequestError && error.is(fault));
      assert.equal(error.status, status);
      assert.equal(error.context.operation, "token.revoke");
      assert.equal(error.code, status === 204 ? undefined : "invalid_client");
      assert.equal(error.retryAfter, status === 204 ? undefined : 9);
      return true;
    });
  }
});

test("revocation refuses tokens issued by another issuer before any request", async () => {
  const { f, tokens } = await loggedIn();
  const foreign = {
    ...tokens,
    claims: { ...tokens.claims, iss: "https://other.example" },
  };
  const before = f.calls.length;

  await assert.rejects(f.client.revoke(foreign), (error) => {
    assert.ok(error.is(ErrIssuerMismatch));
    assert.equal(error.context.operation, "token.revoke");
    return true;
  });
  assert.equal(f.calls.length, before);
});

test("malformed revocation credentials are rejected before reaching the issuer", async () => {
  const { f, tokens } = await loggedIn();
  const before = f.calls.length;
  for (const invalid of [
    null,
    { claims: tokens.claims },
    { claims: tokens.claims, accessToken: " " },
    { claims: tokens.claims, refreshToken: 1, accessToken: tokens.accessToken },
  ]) {
    await assert.rejects(f.client.revoke(invalid), failsWith(ErrInputInvalid));
  }
  assert.equal(f.calls.length, before);
});

test("a transport failure during revocation is a network failure of that operation", async () => {
  const { f, tokens } = await loggedIn();
  f.setResponse((request) => {
    if (request.url.endsWith("/revoke")) throw new Error("offline");
  });
  await assert.rejects(f.client.revoke(tokens), (error) => {
    assert.ok(failsWith(ErrNetworkError)(error));
    assert.equal(error.context.operation, "token.revoke");
    return true;
  });
});

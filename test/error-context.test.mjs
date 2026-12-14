import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import ts from "typescript";
import { Client, RequestError, SdkError } from "../dist/index.js";
import { CeruniteAPI } from "../dist/api.js";
import { wechatTransport } from "../dist/mini.js";
import { fixture, issuer } from "./helpers/issuer.mjs";

const sourceRoot = fileURLToPath(new URL("../src", import.meta.url));
const contextIndex = {
  SdkError: 1,
  ApiError: 1,
  AuthorisationError: 1,
  RequestError: 2,
  TokenVerificationError: 2,
};
const defaulted = ["AuthorisationError", "RequestError", "TokenVerificationError"];

/** 列出目录下的 TypeScript 源代码 */
function sources(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return sources(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

/** 报告上下文参数是否可以携带操作 */
function namesOperation(argument, className) {
  if (!argument) return defaulted.includes(className);
  if (!ts.isObjectLiteralExpression(argument)) return true;
  return argument.properties.some(
    (property) => ts.isSpreadAssignment(property) || property.name?.getText() === "operation",
  );
}

/** 收集那些上下文无法命名操作的错误构造 */
function bareConstructions(path) {
  const text = readFileSync(path, "utf8");
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const found = [];
  /** 访问每个 SDK 错误类的构造方法 */
  function visit(node) {
    const name = ts.isNewExpression(node) ? node.expression.getText(file) : "";
    if (name in contextIndex) {
      const argument = node.arguments?.[contextIndex[name]];
      const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line;
      if (!namesOperation(argument, name)) found.push(`${path}:${line + 1}`);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return found;
}

/** 执行一个操作并返回其失败的公共上下文 */
async function failureContext(operation) {
  try {
    await operation();
  } catch (error) {
    assert.ok(error instanceof SdkError, String(error));
    return { key: error.fault.key, ...error.toJSON() };
  }
  return assert.fail("operation unexpectedly succeeded");
}

test("every failure constructed in the sources names its operation", () => {
  const files = sources(sourceRoot);
  assert.ok(files.length > 20);
  assert.deepEqual(files.flatMap(bareConstructions), []);
});

test("configuration failures name the rejected option", async () => {
  const base = fixture().config;
  const cases = [
    [{ issuer: "http://id.example.test" }, "url_unsafe", "issuer"],
    [{ issuer: issuer + "/tenant" }, "issuer_invalid", "issuer"],
    [{ redirectURI: "not a url" }, "url_invalid", "redirectURI"],
    [{ redirectURI: base.redirectURI + "?state=1" }, "callback_invalid", "redirectURI"],
    [{ clientID: "" }, "client_id_invalid", "clientID"],
    [
      { frontchannelLogoutURI: "https://other.example.test/front" },
      "frontchannel_uri_invalid",
      "frontchannelLogoutURI",
    ],
  ];

  for (const [change, key, resourceID] of cases) {
    const context = await failureContext(() => new Client({ ...base, ...change }));
    assert.equal(context.key, key);
    assert.equal(context.operation, "client.configure");
    assert.equal(context.resource_id, resourceID);
  }
});

test("protocol failures name the operation that was running", async () => {
  const f = fixture();
  f.setDiscovery({ token_endpoint: "https://evil.example/token" });
  assert.deepEqual(await failureContext(() => f.begin()), {
    name: "SdkError",
    key: "endpoint_untrusted",
    message: "endpoint untrusted",
    operation: "issuer.discover",
    resource_id: "token_endpoint",
  });

  // 报告一个客户端的回调、注销和个人资料操作
  const g = fixture();
  await g.begin();
  const tokens = await g.complete();
  const replay = await failureContext(() => g.complete());
  assert.equal(replay.key, "transaction_missing");
  assert.equal(replay.operation, "login.complete");
  const logout = await failureContext(() =>
    g.client.beginLogout(tokens, "https://app.example.test/out?state=1"),
  );
  assert.equal(logout.key, "callback_invalid");
  assert.equal(logout.operation, "logout.begin");
  assert.equal(logout.resource_id, "postLogoutRedirectURI");
  g.setUserinfoSubject("other");
  const profile = await failureContext(() => g.client.userInfo(tokens));
  assert.equal(profile.operation, "userinfo.read");
});

test("issuer rejections name the request that was rejected", async () => {
  const operations = [
    ["/oauth/token", (f) => f.complete(), "token.exchange"],
    ["/keys", (f) => f.complete(), "keys.load"],
    ["/userinfo", (f, tokens) => f.client.userInfo(tokens), "userinfo.read"],
    ["/oauth/token", (f, tokens) => f.client.refresh(tokens), "token.refresh"],
    ["/revoke", (f, tokens) => f.client.revoke(tokens), "token.revoke"],
    [
      "/native/v1/login",
      (f) => f.client.beginMiniLogin("connection", "platform-code"),
      "mini.begin",
    ],
  ];

  for (const [path, run, operation] of operations) {
    const f = fixture();
    await f.begin();
    const tokens =
      operation.startsWith("token.exchange") || path === "/keys" ? undefined : await f.complete();
    f.setResponse((request) =>
      request.url.endsWith(path) ? { status: 502, body: "{}" } : undefined,
    );

    await assert.rejects(run(f, tokens), (error) => {
      const rejection = error.as(RequestError);
      assert.equal(rejection?.status, 502, operation);
      assert.equal(rejection.context.operation, operation);
      return true;
    });
  }
});

test("native and caller input failures name their operation and argument", async () => {
  const f = fixture();
  const input = await failureContext(() => f.client.beginMiniLogin("", "platform-code"));
  assert.equal(input.key, "input_invalid");
  assert.equal(input.operation, "mini.begin");
  assert.equal(input.resource_id, "connectionID");
  assert.equal(f.calls.length, 0);

  const poll = await failureContext(() => f.client.pollMiniLogin("a".repeat(43)));
  assert.equal(poll.key, "transaction_missing");
  assert.equal(poll.operation, "mini.poll");
  const transport = await failureContext(() =>
    wechatTransport({}, "https://passport.example.test/nested"),
  );
  assert.equal(transport.key, "issuer_invalid");
  assert.equal(transport.operation, "native.configure");
  assert.equal(transport.resource_id, "issuer");
});

test("API failures name the registered operation or the low-level request", async () => {
  const api = new CeruniteAPI({
    baseURL: "https://id.example.test",
    /** 拒绝所有存在冲突信封的请求 */
    fetch: async () =>
      new Response(JSON.stringify({ code: 409, msg: "conflict", data: null }), {
        status: 409,
      }),
  });

  const called = await failureContext(() =>
    api.call("getAdminUsersByUid", { params: { uid: "user-1" } }),
  );
  assert.equal(called.key, "api_rejected");
  assert.equal(called.operation, "api.call");
  assert.equal(called.resource_id, "getAdminUsersByUid");
  assert.equal(called.status, 409);
  const parameter = await failureContext(() =>
    api.call("getAdminUsersByUid", { params: { uid: ".." } }),
  );
  assert.equal(parameter.key, "api_input");
  assert.equal(parameter.resource_id, "getAdminUsersByUid");

  const requested = await failureContext(() => api.request("/account/profile"));
  assert.equal(requested.operation, "api.request");
  assert.equal(requested.resource_id, undefined);
  const downloaded = await failureContext(() => api.download("/admin/audit/export"));
  assert.equal(downloaded.operation, "api.download");
  const origin = await failureContext(() => new CeruniteAPI({ baseURL: "http://id.example.test" }));
  assert.equal(origin.operation, "api.configure");
});

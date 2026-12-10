import { test } from "node:test";
import assert from "node:assert/strict";

const builds = await Promise.all(
  ["../dist/api.js", "../dist/cjs/api.js"].map(async (entry) => {
    const imported = await import(entry);
    return { entry, sdk: imported.default ?? imported };
  }),
);
const elevation = [
  "postAdminAuthElevate",
  "postAdminAuthTotp",
  "postAdminAuthPasskeyBegin",
  "postAdminAuthPasskeyFinish",
];
const administrator = [
  "getAdminAuthSession",
  "postAdminAuthLogout",
  "postAdminAuthReauth",
  "postAdminAuthReauthCode",
];

/** 创建一个客户端，该客户端会根据路径记录每个请求的 CSRF 受众 */
function recording(sdk, options = {}, status = 200) {
  const sent = new Map();
  const api = new sdk.CeruniteAPI({
    baseURL: "https://id.example.test",
    /** 将受众名称作为其 CSRF 令牌返回 */
    csrfToken: (audience) => audience,
    /** 记录 CSRF 标头，并以选定的响应状态进行回答 */
    fetch: async (url, request) => {
      sent.set(new URL(url).pathname.slice(7), request.headers["X-CSRF-Token"]);
      return new Response(JSON.stringify({ code: status, data: {} }), {
        status,
      });
    },
    ...options,
  });
  return { api, sent };
}

/** 用占位符填充操作的每个路径参数 */
function parameters(path) {
  const names = [...path.matchAll(/:([A-Za-z_]+)/g)].map((match) => match[1]);
  return Object.fromEntries(names.map((name) => [name, "value"]));
}

for (const { entry, sdk } of builds) {
  test(`every administrator authentication route has a decided CSRF audience in ${entry}`, () => {
    const routes = Object.entries(sdk.apiOperations)
      .filter(([, definition]) => definition.path.startsWith("/admin-auth/"))
      .map(([name]) => name);
    assert.deepEqual(routes.sort(), [...elevation, ...administrator].sort());
  });

  test(`elevation sends the account proof and administrator sessions send their own in ${entry}`, async () => {
    const { api, sent } = recording(sdk);
    for (const name of [...elevation, ...administrator]) await api.call(name);

    for (const name of elevation)
      assert.equal(sent.get(sdk.apiOperations[name].path), "account", name);
    for (const name of administrator)
      assert.equal(sent.get(sdk.apiOperations[name].path), "admin", name);
    assert.equal(sent.get("/admin-auth/reauth/code"), "admin");
  });

  test(`every catalogue route selects the audience of its route group in ${entry}`, async () => {
    const { api, sent } = recording(sdk, {}, 403);
    for (const [name, definition] of Object.entries(sdk.apiOperations)) {
      const input = { params: parameters(definition.path) };
      const calling = api.call(name, input);
      await assert.rejects(calling, (error) => error.is(sdk.ErrApiRejected));
      const path = definition.path.replace(/:([A-Za-z_]+)/g, "value");
      const admin =
        path.startsWith("/admin/") ||
        administrator.some((item) => sdk.apiOperations[item].path === path);
      const expected = name === "getPublicConfig" ? undefined : "account";
      assert.equal(sent.get(path), admin ? "admin" : expected, name);
    }
  });

  test(`low-level requests and query strings follow the same audience rule in ${entry}`, async () => {
    const { api, sent } = recording(sdk);
    await api.request("/admin-auth/reauth/code?hint=1", { method: "POST" });
    await api.request("/admin-auth/elevate?next=1", { method: "POST" });
    await api.request("/admin-authority", { method: "POST" });
    await api.download("/admin/audit/export?event=auth.login");
    assert.equal(sent.get("/admin-auth/reauth/code"), "admin");
    assert.equal(sent.get("/admin-auth/elevate"), "account");
    assert.equal(sent.get("/admin-authority"), "account");
    assert.equal(sent.get("/admin/audit/export"), "admin");

    // 显式配置的受众始终优先
    const fixed = recording(sdk, { audience: "account" });
    await fixed.api.call("postAdminAuthReauthCode", { body: {} });
    assert.equal(fixed.sent.get("/admin-auth/reauth/code"), "account");
  });

  test(`browser options validate the session audience and language preferences in ${entry}`, async () => {
    const invalid = recording(sdk, {
      /** 返回未知的受众 */
      audience: () => "other",
      /** 返回格式错误的语言标签 */
      language: () => "zh_CN",
    });
    await assert.rejects(invalid.api.call("getAuthSession"), (error) => error.is(sdk.ErrApiInput));
    await assert.rejects(invalid.api.call("getAuthSession", { audience: "account" }), (error) =>
      error.is(sdk.ErrApiInput),
    );
    const ordinary = recording(sdk);
    for (const options of [{ audience: null }, { language: "en; q=2" }, { language: 2 }]) {
      await assert.rejects(ordinary.api.request("/auth/session", options), (error) =>
        error.is(sdk.ErrApiInput),
      );
    }
    assert.equal(invalid.sent.size + ordinary.sent.size, 0);

    const language = "en-GB, zh-CN;q=0.9, *;q=0.1";
    const { api } = recording(sdk, {
      /** 接受标准标头语法中的偏好列表 */
      fetch: async (_address, request) => {
        assert.equal(request.headers["Accept-Language"], language);
        return new Response('{"code":200,"data":{}}');
      },
    });
    await api.call("getAuthSession", { language });
  });
}

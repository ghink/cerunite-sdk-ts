import { test } from "node:test";
import assert from "node:assert/strict";

const builds = await Promise.all(
  ["../dist/api.js", "../dist/cjs/api.js"].map(async (entry) => {
    const imported = await import(entry);
    return { entry, sdk: imported.default ?? imported };
  }),
);
const configuration = {
  brand_name: "Example",
  brand_logo_url: "",
  brand_logo_light_url: "",
  brand_favicon_url: "",
  brand_tagline: "",
  default_locale: "en-GB",
  terms_url: "",
  privacy_url: "",
  account_url: "https://account.example.test",
  brand_name_i18n: null,
  brand_tagline_i18n: null,
  registration: true,
  email_enabled: true,
  sms_enabled: false,
  avatar_upload_enabled: true,
  captcha: null,
  password_min_length: 12,
};

/** 创建一个客户端，该客户端记录每个请求，并以给定的数据作为响应 */
function recording(sdk, data = {}, options = {}) {
  const sent = [];
  const api = new sdk.CeruniteAPI({
    baseURL: "https://id.example.test",
    /** 提供固定的 CSRF 令牌 */
    csrfToken: () => "csrf",
    /** 记录请求和成功响应 */
    fetch: async (url, request) => {
      sent.push({ url, ...request });
      return new Response(JSON.stringify({ code: 200, data }));
    },
    ...options,
  });
  return { api, sent };
}

for (const { entry, sdk } of builds) {
  test(`operation audiences include administrator elevation exceptions in ${entry}`, () => {
    assert.equal(sdk.apiOperationAudience("getAuthSession"), "account");
    assert.equal(sdk.apiOperationAudience("postAdminAuthElevate"), "account");
    assert.equal(sdk.apiOperationAudience("getAdminAuthSession"), "admin");
    assert.equal(sdk.apiOperationAudience("getAdminUsersByUid"), "admin");
  });

  test(`query filters are sent when the runtime lacks a parameter count in ${entry}`, async (t) => {
    const descriptor = Object.getOwnPropertyDescriptor(URLSearchParams.prototype, "size");
    delete URLSearchParams.prototype.size;
    t.after(() => Object.defineProperty(URLSearchParams.prototype, "size", descriptor));
    assert.equal(new URLSearchParams("a=1").size, undefined);

    const { api, sent } = recording(sdk);
    await api.call("getAdminUsersByUidAudit", {
      params: { uid: "user-1" },
      query: { page: 3 },
    });
    await api.call("getAdminUsers", { query: { q: "a b", admin: undefined } });
    await api.call("getAdminUsers");
    assert.deepEqual(
      sent.map((request) => request.url),
      [
        "https://id.example.test/api/v1/admin/users/user-1/audit?page=3",
        "https://id.example.test/api/v1/admin/users?q=a+b",
        "https://id.example.test/api/v1/admin/users",
      ],
    );
  });

  test(`the public configuration operation omits credentials and validates in ${entry}`, async () => {
    const { api, sent } = recording(sdk, configuration);
    const called = await api.call("getPublicConfig");
    const direct = await api.publicConfiguration();
    assert.deepEqual(called, configuration);
    assert.deepEqual(direct, configuration);
    for (const request of sent) {
      assert.equal(request.credentials, "omit");
      assert.equal(request.headers["X-CSRF-Token"], undefined);
    }

    const invalid = recording(sdk, {
      ...configuration,
      password_min_length: 4,
    });
    for (const read of [
      () => invalid.api.call("getPublicConfig"),
      () => invalid.api.publicConfiguration(),
    ])
      await assert.rejects(read(), (error) => {
        assert.ok(error.is(sdk.ErrApiResponse));
        assert.equal(error.context.resourceID, "password_min_length");
        return true;
      });
  });

  test(`the audit export is downloaded and other operations stay JSON in ${entry}`, async () => {
    const api = new sdk.CeruniteAPI({
      baseURL: "https://id.example.test",
      /** 回答导出请求，附带文本内容；其他所有内容都包含在一个信封中 */
      fetch: async (url, request) =>
        request.headers.Accept === "text/csv"
          ? new Response("id,event\n1,auth.login\n")
          : new Response(JSON.stringify({ code: 200, data: { items: [], total: 0 } })),
    });

    const exported = await api.call("getAdminAuditExport", {
      query: { event: "auth.login" },
    });
    assert.ok(exported instanceof Blob);
    assert.equal(await exported.text(), "id,event\n1,auth.login\n");
    assert.deepEqual(await api.call("getAdminAudit"), { items: [], total: 0 });
  });

  test(`one call can set its own deadline in ${entry}`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const api = new sdk.CeruniteAPI({
      baseURL: "https://id.example.test",
      /** 等待客户端终止请求 */
      fetch: (_, request) =>
        new Promise((_resolve, reject) => {
          request.signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    });

    const calling = api.call("getAdminAuditExport", { timeoutMs: 90000 });
    let outcome;
    calling.catch((error) => (outcome = error));
    t.mock.timers.tick(89999);
    await Promise.resolve();
    assert.equal(outcome, undefined);

    t.mock.timers.tick(1);
    for (let turn = 0; turn < 10 && !outcome; turn++) await Promise.resolve();
    assert.ok(outcome?.is(sdk.ErrApiTimeout), "the call kept the default deadline");
    await assert.rejects(api.call("getAdminUsers", { timeoutMs: 0 }), (error) =>
      error.is(sdk.ErrApiInput),
    );
  });

  test(`the duplicate mini-program helper is replaced by its registered operation in ${entry}`, async () => {
    const { api, sent } = recording(sdk);
    assert.equal(api.saveMiniProgram, undefined);
    const body = { platform: "wechat", app_id: "wx1" };
    await api.call("postAdminClientsByIdMiniProgramsDirect", {
      params: { id: "client-1" },
      body,
    });
    assert.equal(
      sent[0].url,
      "https://id.example.test/api/v1/admin/clients/client-1/mini-programs/direct",
    );
    assert.equal(sent[0].method, "POST");
    assert.deepEqual(JSON.parse(sent[0].body), body);
  });

  test(`the transmitted address keeps every validated path segment in ${entry}`, async () => {
    const { api, sent } = recording(sdk);
    await api.request("/account/sessions/café");
    await api.request("/account/sessions/a%7Eb?next=/x/../y");
    await api.request("/account//profile");
    assert.deepEqual(
      sent.map((request) => new URL(request.url).pathname),
      [
        "/api/v1/account/sessions/caf%C3%A9",
        "/api/v1/account/sessions/a%7Eb",
        "/api/v1/account//profile",
      ],
    );

    const traversal = "/account/apps/.\t./.\t./.\t./oauth/token";
    for (const path of [traversal, "/account/%2e%2e/x", "/account/./x", "/x/..%2f.."])
      await assert.rejects(api.request(path, { method: "DELETE" }), (error) =>
        error.is(sdk.ErrApiInput),
      );
    assert.equal(sent.length, 3);
  });
}

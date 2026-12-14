import assert from "node:assert/strict";
import { CeruniteAPI, ApiError, ErrApiRejected } from "../dist/api.js";

let raw = "";
for await (const chunk of process.stdin) raw += chunk;
const fixture = JSON.parse(raw);
const csrf = { account: fixture.account_csrf, admin: fixture.admin_csrf };

/** 为隔离的 HTTP 测试数据创建浏览器传输层 */
function client(audience) {
  return new CeruniteAPI({
    baseURL: fixture.origin,
    allowLocalHTTP: true,
    audience,
    /** 返回当前会话受众的凭证 */
    csrfToken: (scope) => csrf[scope],
    /** 选择由测试数据检查的地域设置 */
    language: () => "en-GB",
    /** 发送浏览器身份和可信前端来源 */
    fetch: (url, options) =>
      fetch(url, {
        ...options,
        headers: {
          ...options.headers,
          Origin: "http://localhost:3000",
          Cookie: fixture.cookies,
        },
      }),
  });
}
const account = client("account");
const admin = client("admin");
const branding = await account.publicConfiguration();
assert.equal(typeof branding.brand_name, "string");
assert.equal((await account.call("getAuthSession")).user.uid, fixture.uid);
assert.equal((await admin.call("getAdminAuthSession")).user.uid, fixture.uid);
const stats = await admin.call("getAdminStats");
assert.equal(typeof stats.overview.dau.count, "number");
const created = await admin.call("postAdminClients", {
  body: {
    name: "API contract fixture",
    kind: "public",
    redirect_uris: ["https://fixture.example.test/callback"],
    post_logout_redirect_uris: ["https://fixture.example.test/bye"],
    disabled: true,
    name_i18n: { "en-GB": "API contract fixture" },
  },
});
assert.equal(created.disabled, true);
assert.equal(created.client_secret, undefined);
const detail = await admin.call("getAdminClientsById", {
  params: { id: created.client_id },
});
assert.equal(detail.name_i18n["en-GB"], "API contract fixture");
const renamed = await admin.call("patchAdminClientsById", {
  params: { id: created.client_id },
  body: { name: "Renamed API fixture" },
});
assert.equal(renamed.disabled, true);
assert.deepEqual(renamed.post_logout_redirect_uris, created.post_logout_redirect_uris);
assert.deepEqual(renamed.redirect_uris, created.redirect_uris);
const enabled = await admin.call("patchAdminClientsById", {
  params: { id: created.client_id },
  body: { disabled: false, post_logout_redirect_uris: [] },
});
assert.equal(enabled.disabled, false);
assert.deepEqual(enabled.post_logout_redirect_uris, []);
assert.equal(enabled.name, "Renamed API fixture");
await assert.rejects(
  admin.call("patchAdminClientsById", {
    params: { id: created.client_id },
    body: { access_token_seconds: 1 },
  }),
  (error) => {
    assert.ok(error instanceof ApiError && error.is(ErrApiRejected));
    assert.deepEqual(error.validation, {
      field: "access_token_seconds",
      minimum: 60,
      maximum: 3600,
      unit: "number",
    });
    return true;
  },
);
const params = { uid: fixture.uid };
const user = await admin.call("getAdminUsersByUid", { params });
assert.equal(user.user.uid, fixture.uid);
assert.equal(user.session_count, 2);
const inventory = { params, query: { page: 1 } };
const sessions = await admin.call("getAdminUsersByUidSessions", inventory);
assert.equal(sessions.total, 2);
assert.equal(sessions.items.length, 2);
assert.ok(Array.isArray((await admin.call("getAdminUsersByUidApps", inventory)).items));
assert.ok(Array.isArray((await admin.call("getAdminUsersByUidIdentities", inventory)).items));

const connectors = await admin.call("getAdminConnectors", {
  query: { page: 1, category: "messaging" },
});
assert.equal(connectors.page, 1);
assert.ok(Array.isArray(connectors.drivers));
const settings = await admin.call("getAdminSettings");
assert.equal(typeof settings.min_length, "number");
await assert.rejects(
  admin.call("patchAdminSettings", {
    body: { min_length: 5, expected_revision: settings.revision },
  }),
  (error) => {
    assert.ok(error instanceof ApiError && error.is(ErrApiRejected));
    assert.deepEqual(error.validation, {
      field: "min_length",
      minimum: 12,
      maximum: 96,
      unit: "number",
    });
    return true;
  },
);
const exportData = await admin.call("getAdminAuditExport");
assert.ok((await exportData.text()).includes("event"));
csrf.admin = fixture.account_csrf;
await assert.rejects(
  admin.call("deleteAdminClientsById", { params: { id: created.client_id } }),
  (error) => error instanceof ApiError && error.is(ErrApiRejected) && error.status === 403,
);
csrf.admin = fixture.admin_csrf;
assert.equal(
  (
    await admin.call("deleteAdminClientsById", {
      params: { id: created.client_id },
    })
  ).ok,
  true,
);
process.stdout.write(JSON.stringify({ success: true }));

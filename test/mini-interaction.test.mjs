import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture, json } from "./helpers/issuer.mjs";

const entries = ["../dist/index.js", "../dist/cjs/index.js", "../dist/native/index.js"];
const builds = await Promise.all(
  entries.map(async (entry) => {
    const imported = await import(entry);
    return { entry, sdk: imported.default ?? imported };
  }),
);
const branding = {
  display_name: "Example Shop",
  display_name_i18n: { "zh-CN": "示例商店" },
  logo_url: "https://cdn.example.test/logo.png",
  dark_logo_url: "",
  terms_url: "https://shop.example.test/terms",
  privacy_url: "https://shop.example.test/privacy",
};
const pending = {
  status: "pending",
  step: "code_required",
  identifier: "p***@example.test",
  challenge_id: "challenge-1",
  platform: "wechat",
  scopes: ["openid", "profile"],
  client: { client_id: "client", name: "Shop", name_i18n: null, branding },
  account: { uid: "user-123", display_name: "Person" },
};

/** 启动原生登录，并稍后响应与给定视图相关的交互 */
async function interaction(sdk, view) {
  const f = fixture(undefined, {}, sdk.Client);
  const start = await f.client.beginMiniLogin("connection", "platform-code");
  f.setResponse((request) =>
    request.url.endsWith("/native/v1/interaction") ? json(view) : undefined,
  );
  /** 请求当前交互阶段 */
  const inspect = () => f.client.miniInteraction(start.transactionID, { action: "inspect" });
  return { f, start, inspect };
}

for (const { entry, sdk } of builds) {
  test(`a pending interaction returns the application branding the issuer sent in ${entry}`, async () => {
    const { inspect } = await interaction(sdk, pending);
    const view = await inspect();
    assert.deepEqual(view, pending);
    assert.equal(view.client.branding.terms_url, branding.terms_url);
    assert.equal(view.client.branding.display_name_i18n["zh-CN"], "示例商店");
  });

  test(`an interaction view carries only the documented members in ${entry}`, async () => {
    const extra = {
      ...pending,
      internal_note: "private",
      client: {
        ...pending.client,
        client_secret: "private",
        branding: { ...branding, extra: 1 },
      },
      account: { ...pending.account, email: "private@example.test" },
    };
    const { inspect } = await interaction(sdk, extra);
    const view = await inspect();
    assert.deepEqual(view, pending);
    assert.ok(!JSON.stringify(view).includes("private"));

    const minimal = await interaction(sdk, {
      status: "pending",
      step: "contact_required",
    });
    assert.deepEqual(await minimal.inspect(), {
      status: "pending",
      step: "contact_required",
    });
    const ready = await interaction(sdk, {
      status: "ready",
      client: pending.client,
    });
    assert.deepEqual(await ready.inspect(), { status: "ready" });
  });

  test(`an interaction with members of the wrong type is an invalid response in ${entry}`, async () => {
    const malformed = [
      { scopes: "openid profile" },
      { scopes: ["openid", 5] },
      { client: "client" },
      { client: { name: "Shop" } },
      { client: { ...pending.client, name_i18n: { en: 5 } } },
      { client: { ...pending.client, branding: "logo.png" } },
      { client: { ...pending.client, branding: { ...branding, logo_url: 7 } } },
      { account: { display_name: "Person" } },
      { account: ["user-123"] },
      { platform: 3 },
      { identifier: { value: "p***@example.test" } },
    ];

    for (const change of malformed) {
      const { inspect } = await interaction(sdk, { ...pending, ...change });
      await assert.rejects(inspect(), (error) => {
        assert.ok(error.is(sdk.ErrResponseInvalid), JSON.stringify(change));
        assert.equal(error.context.operation, "mini.interaction");
        return true;
      });
    }
  });

  test(`every native operation applies the same transaction checks in ${entry}`, async () => {
    const f = fixture(undefined, {}, sdk.Client);
    const start = await f.client.beginMiniLogin("connection", "platform-code");
    const other = new sdk.Client({
      ...f.config,
      redirectURI: "https://app.example.test/other",
    });
    const requests = f.calls.length;
    const operations = [
      (client, id) => client.miniInteraction(id, { action: "inspect" }),
      (client, id) => client.pollMiniLogin(id),
      (client, id) => client.cancelMiniLogin(id),
      (client, id) => client.forgetMiniLogin(id),
    ];

    for (const run of operations) {
      for (const id of ["short", "x".repeat(44), "!".repeat(43)])
        await assert.rejects(run(f.client, id), (error) => error.is(sdk.ErrTransactionInvalid));
      await assert.rejects(run(other, start.transactionID), (error) =>
        error.is(sdk.ErrTransactionInvalid),
      );
    }
    assert.equal(f.calls.length, requests);
    assert.ok(await f.store.read("mini:" + start.transactionID));

    // 没有请求处理器的存储事务无法到达签发方
    const key = "mini:" + start.transactionID;
    const stored = JSON.parse(await f.store.read(key));
    delete stored.handle;
    await f.store.put(key, JSON.stringify(stored), stored.expires_at);
    for (const run of operations.slice(0, 3))
      await assert.rejects(run(f.client, start.transactionID), (error) =>
        error.is(sdk.ErrTransactionInvalid),
      );
    assert.equal(f.calls.length, requests);
  });
}

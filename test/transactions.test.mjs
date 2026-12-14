import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { test } from "node:test";
import {
  BrowserTransactions,
  Client,
  ErrTransactionInvalid,
  ErrTransactionLimit,
  ErrTransactionStorageUnavailable,
  MemoryTransactions,
  SdkError,
  browserClient,
  webCryptoAdapter,
} from "../dist/index.js";
import { fixture, sharedSessionStorage } from "./helpers/issuer.mjs";

test("custom storage failures keep their cause and stable operation across transaction flows", async () => {
  const key = "A".repeat(43);
  let failure = new Error("storage offline");
  /** 报告测试数据存储失败 */
  async function unavailable() {
    throw failure;
  }
  const { client } = fixture(undefined, {
    transactions: { put: unavailable, read: unavailable, consume: unavailable },
  });

  for (const [operation, action] of [
    ["transaction.put", () => client.beginLogin()],
    ["transaction.read", () => client.pollMiniLogin(key)],
    ["transaction.consume", () => client.forgetImpersonation(key)],
  ]) {
    await assert.rejects(
      action,
      (err) =>
        err.is(ErrTransactionStorageUnavailable) &&
        err.context.operation === operation &&
        err.cause === failure,
    );
  }
  failure = new SdkError(ErrTransactionLimit, { operation: "transaction.put" });
  await assert.rejects(
    () => client.beginLogin(),
    (err) => err === failure,
  );
});

/** 创建具有索引键的隔离浏览器存储 */
function storageFixture() {
  return sharedSessionStorage()().storage;
}

/** 替换某个测试的全局变量，并在之后恢复它 */
function replaceGlobal(t, name, value) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete globalThis[name];
  });
}

for (const kind of ["memory", "browser"]) {
  test(`${kind} transactions reclaim 1000 expired entries and retain live capacity`, async () => {
    let now = 1000;
    const storage = storageFixture();
    const store =
      kind === "memory"
        ? new MemoryTransactions(() => now)
        : new BrowserTransactions(storage, "review.tx.", () => now);
    storage.setItem("another.application", "retained");
    for (let index = 0; index < 1000; index++) await store.put(`old:${index}`, "old", now + 600000);

    // 在容量达到上限时拒绝新的条目，同时仍会替换现有的条目
    await assert.rejects(
      store.put("overflow", "value", now + 600000),
      (error) => error instanceof SdkError && error.is(ErrTransactionLimit),
    );
    await store.put("old:0", "replacement", now + 600000);
    assert.equal(await store.read("old:0"), "replacement");

    // 在引入和消耗新条目之前，回收所有过期的条目
    now += 600000;
    await store.put("new", "live", now + 600000);
    assert.equal(await store.read("old:1"), undefined);
    assert.equal(await store.consume("old:2"), undefined);
    assert.deepEqual(await Promise.all([store.consume("new"), store.consume("new")]), [
      "live",
      undefined,
    ]);
    assert.equal(storage.getItem("another.application"), "retained");
    if (kind === "browser") assert.equal(storage.length, 1);
  });

  test(`${kind} transaction expiry uses the injected clock at its exact deadline`, async () => {
    let now = 1000;
    const store =
      kind === "memory"
        ? new MemoryTransactions(() => now)
        : new BrowserTransactions(storageFixture(), undefined, () => now);
    for (const expiry of [NaN, Infinity, now, now - 1])
      await assert.rejects(
        store.put("invalid", "value", expiry),
        (error) => error instanceof SdkError && error.is(ErrTransactionInvalid),
      );
    await store.put("read", "one", 2000);
    await store.put("consume", "two", 2000);
    now = 1999;
    assert.equal(await store.read("read"), "one");
    now = 2000;
    assert.equal(await store.consume("consume"), undefined);
    assert.equal(await store.read("read"), undefined);
    assert.equal(await store.consume("read"), undefined);
  });
}

test("browser transactions survive recreation and discard malformed namespaced entries", async () => {
  const storage = storageFixture();
  const store = new BrowserTransactions(storage, "flow.", () => 1000);
  await store.put("pending", "original", 2000);
  for (const [key, value] of Object.entries({
    invalid: "{",
    null: "null",
    missing: "{}",
    expired: '{"value":"old","expiresAt":1000}',
  }))
    storage.setItem("flow." + key, value);
  storage.setItem("other.flow", "untouched");
  const restored = new BrowserTransactions(storage, "flow.", () => 1500);
  storage.setItem("flow.legacy", '{"value":"old","expiresAt":2000}');
  assert.equal(await restored.consume("legacy"), "old");
  assert.equal(await restored.read("pending"), "original");
  assert.equal(storage.length, 2);
  assert.equal(await restored.consume("pending"), "original");
  assert.equal(await store.consume("pending"), undefined);
});

test("default client transactions share the protocol clock and recover after abandoned flows expire", async () => {
  let now = 1000;
  const client = new Client({
    issuer: "https://issuer.example",
    clientID: "application",
    redirectURI: "https://application.example/callback",
    crypto: webCryptoAdapter(webcrypto),
    /** 当支持设置发送请求时，测试失败 */
    transport: async () => assert.fail("support setup does not send a request"),
    /** 读取受控的协议时钟 */
    now: () => now,
  });
  for (let index = 0; index < 1000; index++)
    await client.beginImpersonation({ subject: "subject", actor: "actor" });
  await assert.rejects(client.beginImpersonation({ subject: "subject", actor: "actor" }), (error) =>
    error.is(ErrTransactionLimit),
  );

  now += 600000;
  const next = await client.beginImpersonation({
    subject: "subject",
    actor: "actor",
  });
  assert.equal(next.expiresAt, now + 600000);
  await client.forgetImpersonation(next.state);
});

test("browser factory applies the configured protocol clock to its default storage", async (t) => {
  const storage = storageFixture();
  replaceGlobal(t, "localStorage", storage);
  replaceGlobal(t, "sessionStorage", storageFixture());
  const client = browserClient({
    issuer: "https://issuer.example",
    clientID: "application",
    redirectURI: "https://application.example/callback",
    /** 修复了协议时钟 */
    now: () => 1000,
  });

  const request = await client.beginImpersonation({
    subject: "subject",
    actor: "actor",
  });
  assert.equal(storage.length, 1);
  const key = storage.key(0);
  const entry = JSON.parse(storage.getItem(key));
  assert.equal(entry.expires_at, 601000);
  const { client_id, redirect_uri, expires_at, ...rest } = JSON.parse(entry.value);
  assert.equal(client_id, "application");
  assert.equal(redirect_uri, "https://application.example/callback");
  assert.equal(expires_at, entry.expires_at);
  assert.ok(Object.keys(rest).every((name) => !/[A-Z]/.test(name)));

  // 模拟升级前写入的事务，验证已有流程仍可结束
  const value = JSON.stringify({
    ...rest,
    clientID: client_id,
    redirectURI: redirect_uri,
    expiresAt: expires_at,
  });
  storage.setItem(key, JSON.stringify({ value, expiresAt: expires_at }));
  await client.forgetImpersonation(request.state);
  assert.equal(storage.length, 0);
});

test("denied tab storage fails at construction with a private browser cause", (t) => {
  const denied = new DOMException("private storage detail", "SecurityError");
  replaceGlobal(t, "localStorage", undefined);
  replaceGlobal(t, "sessionStorage", undefined);
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    /** 模拟浏览器拒绝访问标签页存储 */
    get() {
      throw denied;
    },
  });
  assert.throws(
    () => new BrowserTransactions(),
    (error) =>
      error.is(ErrTransactionStorageUnavailable) &&
      error.cause === denied &&
      error.context.operation === "transaction.storage",
  );
});

test("transaction reads and consumes preserve SDK failures raised by a custom lock", async () => {
  const failure = new SdkError(ErrTransactionLimit, {
    operation: "custom.lock",
  });
  const store = new BrowserTransactions(storageFixture(), undefined, undefined, {
    /** 拒绝一个具有机密性失败的独占存储操作 */
    async request() {
      throw failure;
    },
  });
  await assert.rejects(store.read("key"), (error) => error === failure);
  await assert.rejects(store.consume("key"), (error) => error === failure);
});

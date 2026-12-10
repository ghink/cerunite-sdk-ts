import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BrowserTransactions,
  Client,
  ErrTransactionMissing,
  ErrTransactionLimit,
  ErrTransactionStorageUnavailable,
  SdkError,
} from "../dist/index.js";
import { fixture, sharedSessionStorage } from "./helpers/issuer.mjs";

/** 创建一个独立的存储区域 */
function storageArea() {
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

/** 安装同源共享存储，并返回用于创建同一浏览器各标签页的函数 */
function browser(t, options = {}) {
  const locks = "locks" in options ? options.locks : globalThis.navigator.locks;
  const shared = storageArea();
  replaceGlobal(t, "localStorage", shared);
  replaceGlobal(t, "navigator", { locks });

  return {
    shared,
    /** 打开一个带有自己的标签页存储和默认事务存储的标签页 */
    tab(now) {
      const own = storageArea();
      replaceGlobal(t, "sessionStorage", own);
      return { own, store: new BrowserTransactions(undefined, undefined, now) };
    },
  };
}

/** 创建一种锁管理器，用于记录每个请求的锁名称 */
function recordingLocks() {
  const names = [];
  let queue = Promise.resolve();
  return {
    names,
    /** 在之前请求的步骤之后执行每个步骤 */
    request(name, step) {
      names.push(name);
      const result = queue.then(() => step());
      queue = result.catch(() => undefined);
      return result;
    },
  };
}

test("a login begun in one tab completes once in another tab of the same browser", async (t) => {
  const f = fixture();
  const tabs = browser(t);
  const first = tabs.tab(f.config.now),
    second = tabs.tab(f.config.now),
    third = tabs.tab(f.config.now);
  const opener = new Client({ ...f.config, transactions: first.store });
  const receiver = new Client({ ...f.config, transactions: second.store });
  const replay = new Client({ ...f.config, transactions: third.store });

  // 从第一个标签页开始，该标签页自身没有存储内容
  await f.begin({ appState: "/inbox" }, opener);
  const callback = f.callback();
  assert.equal(first.own.length, 0);
  assert.equal(tabs.shared.length, 1);

  // 在通过电子邮件链接打开的标签页中完成操作，并拒绝所有重复请求
  const completion = await receiver.completeLogin(callback);
  assert.equal(completion.appState, "/inbox");
  assert.equal(completion.tokens.claims.sub, "user-123");
  assert.equal(tabs.shared.length, 0);
  for (const client of [opener, receiver, replay])
    await assert.rejects(
      client.completeLogin(callback),
      (error) => error instanceof SdkError && error.is(ErrTransactionMissing),
    );
});

test("concurrent tabs consume a shared transaction exactly once under the origin lock", async (t) => {
  const locks = recordingLocks();
  const tabs = browser(t, { locks });
  const stores = [1, 2, 3, 4].map(() => tabs.tab(() => 1000).store);
  await stores[0].put("login:state", "evidence", 2000);

  const results = await Promise.all(stores.map((store) => store.consume("login:state")));
  assert.deepEqual(
    results.filter((value) => value !== undefined),
    ["evidence"],
  );
  assert.deepEqual(locks.names, Array(5).fill("cerunite.tx.lock"));
  assert.equal(tabs.shared.length, 0);
});

test("shared stores admit a new entry under the same lock that protects consumption", async (t) => {
  const locks = recordingLocks();
  const tabs = browser(t, { locks });
  const first = tabs.tab(() => 1000).store;
  const second = tabs.tab(() => 1000).store;
  for (let i = 0; i < 999; i++)
    tabs.shared.setItem("cerunite.tx." + i, JSON.stringify({ value: "proof", expiresAt: 2000 }));

  const results = await Promise.allSettled([
    first.put("first", "proof", 2000),
    second.put("second", "proof", 2000),
  ]);
  assert.equal(results[0].status, "fulfilled");
  assert.equal(results[1].status, "rejected");
  assert.ok(results[1].reason.is(ErrTransactionLimit));
  assert.deepEqual(locks.names, Array(2).fill("cerunite.tx.lock"));
  assert.equal(tabs.shared.length, 1000);
});

test("shared transactions keep their deadline and never leave the browser profile", async (t) => {
  let now = 1000;
  const tabs = browser(t);
  const first = tabs.tab(() => now),
    second = tabs.tab(() => now);
  await first.store.put("login:expired", "evidence", 2000);
  await first.store.put("login:live", "evidence", 2000);

  const other = new BrowserTransactions(storageArea(), undefined, () => now);
  assert.equal(await other.consume("login:live"), undefined);
  assert.equal(await second.store.read("login:live"), "evidence");

  now = 2000;
  assert.equal(await second.store.consume("login:expired"), undefined);
  assert.equal(await second.store.read("login:live"), undefined);
  assert.equal(tabs.shared.length, 0);
});

test("the default store stays in the tab when cross-tab locking is unavailable", async (t) => {
  const tabs = browser(t, { locks: undefined });
  const first = tabs.tab(() => 1000),
    second = tabs.tab(() => 1000);
  await first.store.put("login:state", "evidence", 2000);

  assert.equal(tabs.shared.length, 0);
  assert.equal(first.own.length, 1);
  assert.equal(await second.store.consume("login:state"), undefined);
  assert.equal(await first.store.consume("login:state"), "evidence");
});

test("explicit browser storage requires a cross-tab lock manager", async (t) => {
  const { shared } = browser(t, { locks: undefined });
  assert.throws(
    () => new BrowserTransactions(shared),
    (error) =>
      error.is(ErrTransactionStorageUnavailable) &&
      error.context.operation === "transaction.storage",
  );

  const locks = recordingLocks();
  const first = new BrowserTransactions(shared, undefined, () => 1000, locks);
  const second = new BrowserTransactions(shared, undefined, () => 1000, locks);
  await first.put("login:state", "evidence", 2000);
  assert.deepEqual(
    await Promise.all([first.consume("login:state"), second.consume("login:state")]),
    ["evidence", undefined],
  );
});

test("the default store stays in the tab when origin-wide storage is denied", async (t) => {
  const tabs = browser(t);
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    /** 作为浏览器拒绝访问被屏蔽的网站数据 */
    get() {
      throw new Error("access denied");
    },
  });
  const tab = tabs.tab(() => 1000);
  await tab.store.put("login:state", "evidence", 2000);
  assert.equal(tab.own.length, 1);
  assert.equal(await tab.store.consume("login:state"), "evidence");
});

test("a failed lock request reports unavailable storage and keeps the transaction", async (t) => {
  let failing = false;
  const locks = {
    /** 在运行其步骤之前拒绝第一个锁定请求 */
    request: async (name, step) => {
      if (failing) throw new Error("lock manager detail");
      return step();
    },
  };
  const tabs = browser(t, { locks });
  const tab = tabs.tab(() => 1000);
  await tab.store.put("login:state", "evidence", 2000);
  failing = true;

  await assert.rejects(tab.store.consume("login:state"), (error) => {
    assert.ok(error.is(ErrTransactionStorageUnavailable));
    assert.equal(error.context.operation, "transaction.consume");
    assert.ok(!JSON.stringify(error).includes("lock manager detail"));
    return true;
  });
  failing = false;
  assert.equal(await tab.store.consume("login:state"), "evidence");
});

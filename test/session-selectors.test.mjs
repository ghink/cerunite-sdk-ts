import { test } from "node:test";
import assert from "node:assert/strict";
import { BrowserSessions, ErrLogoutStateUnavailable, ErrSessionLoggedOut } from "../dist/index.js";
import { fixture, issuer, sharedSessionStorage } from "./helpers/issuer.mjs";

const receiver = "https://app.example.test/front";
const halfHour = 30 * 60 * 1000;

/** 模拟不可用的选择器写入 */
function unavailableWrite() {
  throw new DOMException("quota", "QuotaExceededError");
}

/** 统计由测试数据签发方接收到的刷新请求数量 */
function exchanges(f) {
  return f.calls.filter(
    (call) => new URLSearchParams(call.body).get("grant_type") === "refresh_token",
  ).length;
}

test("unavailable selector storage suspends refresh and a verified replacement is adopted without a second exchange", async (t) => {
  for (const stage of ["renewal", "adoption"]) {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const f = fixture(undefined, { frontchannelLogoutURI: receiver });
    f.setClaims({ sid: "held-session" });
    await f.begin();
    const original = await f.complete();

    const view = sharedSessionStorage()();
    const tab = new BrowserSessions(f.client, { ...view, now: f.config.now });
    tab.accept(original);
    const write = view.storage.setItem;

    try {
      view.storage.setItem = unavailableWrite;
      if (stage === "renewal") t.mock.timers.tick(halfHour);
      for (let attempt = 0; attempt < 2; attempt++) {
        await assert.rejects(tab.refresh(), (error) => error.is(ErrLogoutStateUnavailable));
        assert.equal(exchanges(f), stage === "renewal" ? 0 : 1);
        assert.equal(tab.tokens, undefined);
      }

      view.storage.setItem = write;
      if (stage === "renewal") {
        assert.equal((await tab.userInfo()).sub, original.claims.sub);
        assert.equal(exchanges(f), 0);
      }
      const recovered = await tab.refresh();
      assert.equal(tab.tokens, recovered);
      assert.notEqual(original.refreshToken, recovered.refreshToken);
      assert.equal(exchanges(f), 1);
    } finally {
      tab.close();
      t.mock.timers.reset();
    }
  }
});

test("a suspended rotation is discarded when the selector expires or logout reaches another tab", async (t) => {
  for (const outcome of ["expired", "logout"]) {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const f = fixture(undefined, { frontchannelLogoutURI: receiver });
    f.setClaims({ sid: "held-session" });
    await f.begin();
    const shared = sharedSessionStorage()();
    const tab = new BrowserSessions(f.client, {
      storage: shared.storage,
      events: new EventTarget(),
      now: f.config.now,
    });

    const frame = new BrowserSessions(f.client, {
      ...shared,
      now: f.config.now,
    });
    try {
      tab.accept(await f.complete());
      const write = shared.storage.setItem;
      shared.storage.setItem = unavailableWrite;
      await assert.rejects(tab.refresh(), (error) => error.is(ErrLogoutStateUnavailable));
      shared.storage.setItem = write;

      if (outcome === "expired") f.advance(2 * 60 * 60 * 1000 + 1);
      else assert.equal(frame.handleFrontchannel(notification("held-session")), true);
      const expected = outcome === "expired" ? ErrLogoutStateUnavailable : ErrSessionLoggedOut;
      await assert.rejects(tab.refresh(), (error) => error.is(expected));
      assert.equal(tab.tokens, undefined);
      assert.equal(exchanges(f), 1);
    } finally {
      tab.close();
      frame.close();
      t.mock.timers.reset();
    }
  }
});

/** 为会话标识符构建注销通知地址 */
function notification(sid) {
  const url = new URL(receiver);
  url.searchParams.set("iss", issuer);
  url.searchParams.set("sid", sid);
  return url.href;
}

/** 创建一个标签页，其中包含已验证的会话和共享存储上的接收器框架 */
async function tabAndFrame(t) {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const f = fixture(undefined, { frontchannelLogoutURI: receiver });
  f.setClaims({ sid: "held-session" });
  await f.begin();
  const tokens = await f.complete();
  const view = sharedSessionStorage();
  const reasons = [];
  const tab = new BrowserSessions(f.client, {
    ...view(),
    now: f.config.now,
    /** 记录会话结束的原因 */
    onLogout: (reason) => reasons.push(reason),
  });
  const frameView = view();
  const frame = new BrowserSessions(f.client, {
    ...frameView,
    now: f.config.now,
  });
  tab.accept(tokens);

  /** 同时推进协议时钟和续期计时器 */
  function elapse(milliseconds) {
    for (let passed = 0; passed < milliseconds; passed += halfHour) {
      f.advance(halfHour);
      t.mock.timers.tick(halfHour);
    }
  }
  return { f, tab, frame, frameView, tokens, reasons, elapse };
}

test("a tab that holds a session stays reachable by logout notifications while idle", async (t) => {
  const { tab, frame, reasons, elapse } = await tabAndFrame(t);
  elapse(5 * 60 * 60 * 1000);

  assert.equal(frame.handleFrontchannel(notification("held-session")), true);
  await Promise.resolve();
  assert.equal(tab.tokens, undefined);
  assert.deepEqual(reasons, ["frontchannel"]);
  tab.close();
  frame.close();
});

test("the first operation after sleep ends a session whose registration expired", async (t) => {
  for (const first of ["timer", "tokens", "refresh", "userInfo"]) {
    const { f, tab, frame, reasons } = await tabAndFrame(t);
    try {
      f.advance(4 * halfHour + 1);
      if (first === "timer") t.mock.timers.tick(halfHour);
      else if (first === "tokens") assert.equal(tab.tokens, undefined);
      else await assert.rejects(tab[first](), (error) => error.is(ErrLogoutStateUnavailable));
      assert.deepEqual(reasons, ["local"]);
      assert.equal(tab.tokens, undefined);
      assert.equal(exchanges(f), 0);
    } finally {
      tab.close();
      frame.close();
      t.mock.timers.reset();
    }
  }
});

test("selector renewal stops when the session is cleared or closed", async (t) => {
  for (const end of ["clear", "close"]) {
    const { tab, frame, frameView, elapse } = await tabAndFrame(t);
    tab[end]();
    elapse(3 * 60 * 60 * 1000);

    assert.equal(frame.handleFrontchannel(notification("held-session")), false);
    assert.equal(frameView.storage.length, 0);
    tab.close();
    frame.close();
    t.mock.timers.reset();
  }
});

test("renewal ends a session whose logout notification never reached the tab", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const f = fixture(undefined, { frontchannelLogoutURI: receiver });
  f.setClaims({ sid: "held-session" });
  await f.begin();
  const tokens = await f.complete();
  const view = sharedSessionStorage();
  const reasons = [];

  // 将共享存储的标签页赋予一个永远不会触发的事件目标
  const tab = new BrowserSessions(f.client, {
    storage: view().storage,
    events: new EventTarget(),
    now: f.config.now,
    /** 记录会话结束的原因 */
    onLogout: (reason) => reasons.push(reason),
  });
  const frame = new BrowserSessions(f.client, { ...view(), now: f.config.now });
  tab.accept(tokens);
  assert.equal(frame.handleFrontchannel(notification("held-session")), true);
  await Promise.resolve();
  assert.deepEqual(reasons, []);

  f.advance(halfHour);
  t.mock.timers.tick(halfHour);
  assert.equal(tab.tokens, undefined);
  assert.deepEqual(reasons, ["frontchannel"]);
  tab.close();
  frame.close();
});

test("unknown sessions are still ignored and never stored", async (t) => {
  const { frame, frameView, elapse, tab } = await tabAndFrame(t);
  const size = frameView.storage.length;
  elapse(3 * 60 * 60 * 1000);
  for (let index = 0; index < 50; index++)
    assert.equal(frame.handleFrontchannel(notification("unknown-" + index)), false);
  assert.equal(frameView.storage.length, size);
  tab.close();
  frame.close();
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto, createHash } from "node:crypto";
import {
  Client,
  MemoryTransactions,
  webCryptoAdapter,
  BrowserSessions,
  ErrImpersonationEnded,
  ErrImpersonationForgotten,
  ErrImpersonationIdentityMismatch,
  ErrImpersonationInvalid,
  ErrImpersonationResponseInvalid,
  ErrImpersonationScopeInvalid,
  ErrRequestFailed,
  ErrResponseInvalid,
  ErrScopeInvalid,
  ErrSessionTokensUnverified,
  ErrTransactionInvalid,
  ErrTransactionMissing,
} from "../dist/index.js";

import { fixture } from "./helpers/impersonation.mjs";
import { failsWith } from "./helpers/issuer.mjs";

test("impersonation uses distinct one-use PKCE state and validates actor before acceptance", async () => {
  const f = fixture(),
    flow = await f.begin();
  assert.equal(Object.isFrozen(flow), true);
  assert.equal(Object.isFrozen(flow.scopes), true);
  assert.equal(flow.clientID, "support-client");
  assert.equal(flow.verifier, undefined);

  const session = await f.complete(flow);
  assert.equal(f.count("/token"), 1);
  assert.equal(f.count("/userinfo"), 1);
  assert.equal(session.info.subject, "target-uid");
  assert.equal(session.info.actor, "actor-uid");
  assert.equal(Object.isFrozen(session), true);
  assert.equal(Object.isFrozen(session.info.scopes), true);
  assert.equal(session.accessToken, undefined);
  assert.equal(session.claims, undefined);
  assert.equal(session.idToken, undefined);
  assert.equal(JSON.stringify(session).includes("secret"), false);
  assert.equal(f.client.isVerifiedTokenSet(session), false);

  // 执行凭证消耗和幂等会话清理操作
  await assert.rejects(() => f.complete(flow), failsWith(ErrTransactionMissing));
  assert.equal(f.count("/token"), 1);
  await session.userInfo();
  assert.equal(f.count("/userinfo"), 2);
  await session.close();
  await session.close();
  assert.equal(f.count("/revoke"), 1);
  await assert.rejects(() => session.userInfo(), failsWith(ErrImpersonationEnded));
});

test("simultaneous exchange atomically consumes the same transaction once", async () => {
  const f = fixture(),
    flow = await f.begin();
  const results = await Promise.allSettled([f.complete(flow), f.complete(flow)]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(f.count("/token"), 1);
});

test("impersonation deadlines consume token latency and identity verification time", async (t) => {
  for (const delays of [
    { response: 0, profile: 0 },
    { response: 9000, profile: 0 },
    { response: 0, profile: 9000 },
    { response: 9000, profile: 9000 },
    { response: 301000, profile: 0 },
    { response: 0, profile: 301000 },
  ]) {
    await t.test(`response ${delays.response} profile ${delays.profile}`, async () => {
      const f = fixture(),
        flow = await f.begin(),
        startedAt = f.config.now();
      f.response(() => f.advance(delays.response));
      f.profile(() => f.advance(delays.profile));

      if (delays.response + delays.profile >= 300000) {
        await assert.rejects(() => f.complete(flow), failsWith(ErrImpersonationEnded));
        assert.equal(f.count("/revoke"), 1);
        return;
      }

      const session = await f.complete(flow);
      assert.equal(session.info.expiresAt, startedAt + 300000);
      assert.equal(
        session.info.expiresAt - f.config.now(),
        300000 - delays.response - delays.profile,
      );
      await session.close();
    });
  }
});

/** 描述签发方个人资料中存在无效主体或操作者的情况 */
function invalidIdentities() {
  return {
    "missing actor": [ErrResponseInvalid, null, (p) => delete p.act],
    "null actor": [
      ErrResponseInvalid,
      null,
      (p) => {
        p.act = null;
      },
    ],

    // 将记录的参与者和主体与预期的身份进行比对
    "wrong actor": [
      ErrImpersonationIdentityMismatch,
      null,
      (p) => {
        p.act.sub = "other";
      },
    ],
    "wrong target": [
      ErrImpersonationIdentityMismatch,
      null,
      (p) => {
        p.sub = "other";
      },
    ],

    "nested actor": [
      ErrImpersonationIdentityMismatch,
      null,
      (p) => {
        p.act.act = { sub: "other" };
      },
    ],
    "actor issuer": [
      ErrImpersonationIdentityMismatch,
      null,
      (p) => {
        p.act.iss = "other";
      },
    ],
  };
}

/** 描述交换响应，其中 SDK 必须拒绝这些响应的凭据或生命周期 */
function invalidExchanges() {
  return {
    "ID token": [
      ErrImpersonationResponseInvalid,
      (p) => {
        p.id_token = "unexpected";
      },
    ],
    "null ID token": [
      ErrImpersonationResponseInvalid,
      (p) => {
        p.id_token = null;
      },
    ],

    "refresh token": [
      ErrImpersonationResponseInvalid,
      (p) => {
        p.refresh_token = "unexpected";
      },
    ],
    "wrong issued type": [
      ErrImpersonationResponseInvalid,
      (p) => {
        p.issued_token_type = "id_token";
      },
    ],

    // 验证已颁发的凭据的生命周期和作用域
    "long expiry": [
      ErrImpersonationResponseInvalid,
      (p) => {
        p.expires_in = 301;
      },
    ],
    "fractional expiry": [
      ErrImpersonationResponseInvalid,
      (p) => {
        p.expires_in = 1.5;
      },
    ],

    "zero expiry": [
      ErrImpersonationResponseInvalid,
      (p) => {
        p.expires_in = 0;
      },
    ],

    "missing scope": [ErrResponseInvalid, (p) => delete p.scope],
    "extra scope": [
      ErrImpersonationScopeInvalid,
      (p) => {
        p.scope = "openid profile email";
      },
    ],
    "duplicate scope": [
      ErrScopeInvalid,
      (p) => {
        p.scope = "openid openid";
      },
    ],
    "header injection": [
      ErrImpersonationResponseInvalid,
      (p) => {
        p.access_token = "unsafe\r\nheader";
      },
    ],
  };
}

test("rejects actor substitution, nesting, unknown identity and oversized grants", async (t) => {
  const changes = { ...invalidIdentities(), ...invalidExchanges() };

  for (const [name, [expected, response, profile]] of Object.entries(changes))
    await t.test(name, async () => {
      const f = fixture(),
        flow = await f.begin();
      if (response) f.response(response);
      if (profile) f.profile(profile);
      await assert.rejects(() => f.complete(flow), failsWith(expected));
      await assert.rejects(() => f.complete(flow), failsWith(ErrTransactionMissing));
      assert.equal(f.count("/token"), 1);
      if (profile) assert.equal(f.count("/revoke"), 1);
    });
});

test("stored transaction is scoped to issuer, client, purpose, identities and time", async (t) => {
  const expected = {
    state: ErrImpersonationInvalid,
    scope: ErrImpersonationScopeInvalid,
    actor: ErrImpersonationInvalid,
  };

  // 在发送一次性票据之前，先篡改存储的权限信息
  for (const [name, mutate] of Object.entries({
    /** 更改存储的签发方 */
    issuer: (tx) => {
      tx.issuer = "https://other.example.test";
    },
    /** 更改所属客户端 */
    client: (tx) => {
      tx.client_id = "other";
    },
    /** 替代浏览器登录操作 */
    purpose: (tx) => {
      tx.purpose = "login";
    },

    /** 终止事务 */
    expired: (tx) => {
      tx.expires_at = 0;
    },
    /** 将生命周期延长至超出规定的限制 */
    future: (tx) => {
      tx.expires_at = Date.now() + 3600000;
    },
    /** 替代另一个流程状态 */
    state: (tx) => {
      tx.state = "B".repeat(43);
    },

    /** 将凭证验证器替换为无效值 */
    verifier: (tx) => {
      tx.verifier = "bad";
    },
    /** 请求刷新权限 */
    scope: (tx) => {
      tx.scopes = ["openid", "offline_access"];
    },

    /** 用管理员替换目标 */
    actor: (tx) => {
      tx.actor = tx.subject;
    },
  }))
    await t.test(name, async () => {
      const f = fixture(),
        flow = await f.begin(),
        key = "impersonation:" + flow.state;
      const tx = JSON.parse(await f.store.consume(key));
      mutate(tx);
      await f.store.put(key, JSON.stringify(tx), flow.expiresAt);
      await assert.rejects(
        () => f.complete(flow),
        failsWith(expected[name] ?? ErrTransactionInvalid),
      );
      assert.equal(f.count("/token"), 0);
    });
});

test("local close fails closed while retaining failed revocation for retry", async () => {
  const f = fixture(),
    session = await f.complete(await f.begin());
  f.setRevokeFail(true);
  await assert.rejects(() => session.close(), failsWith(ErrRequestFailed));
  await assert.rejects(() => session.userInfo(), failsWith(ErrImpersonationEnded));
  f.setRevokeFail(false);
  await Promise.all([session.close(), session.close()]);
  assert.equal(f.count("/revoke"), 2);
});

test("revocation during UserInfo prevents the in-flight profile from escaping", async () => {
  const f = fixture(),
    session = await f.complete(await f.begin());
  let release;
  f.gate(
    new Promise((resolve) => {
      release = resolve;
    }),
  );
  const pending = session.userInfo();
  await session.close();
  release();
  await assert.rejects(() => pending, failsWith(ErrImpersonationEnded));
});

test("later actor changes fail closed and cannot resume from a corrected response", async () => {
  const f = fixture(),
    session = await f.complete(await f.begin());
  f.profile((p) => delete p.act);
  await assert.rejects(() => session.userInfo(), failsWith(ErrResponseInvalid));
  f.profile(() => {});
  await assert.rejects(() => session.userInfo(), failsWith(ErrImpersonationEnded));
  await session.close();
});

test("local deadline, forget and normal login state stay separate", async () => {
  const f = fixture(),
    flow = await f.begin();
  await assert.rejects(
    () => f.client.completeLogin(f.config.redirectURI + "?state=" + flow.state + "&code=x"),
    failsWith(ErrTransactionMissing),
  );
  const session = await f.complete(flow);
  f.advance(300001);
  await assert.rejects(() => session.userInfo(), failsWith(ErrImpersonationEnded));
  assert.equal(f.count("/userinfo"), 1);
  session.forget();
  await assert.rejects(() => session.close(), failsWith(ErrImpersonationForgotten));
  assert.equal(f.count("/revoke"), 0);
});

test("invalid options, noncanonical tickets and OAuth errors never expose secrets", async () => {
  const f = fixture();
  for (const [options, expected] of [
    [{ subject: "same", actor: "same" }, ErrImpersonationInvalid],
    [{ subject: "", actor: "actor" }, ErrImpersonationInvalid],
    [
      { subject: "user", actor: "actor", scopes: ["openid", "offline_access"] },
      ErrImpersonationScopeInvalid,
    ],
  ])
    await assert.rejects(() => f.client.beginImpersonation(options), failsWith(expected));
  assert.equal(f.calls.length, 0);

  const flow = await f.begin();
  await assert.rejects(
    () => f.client.completeImpersonation(flow.state, "not-a-ticket"),
    failsWith(ErrImpersonationInvalid),
  );
  assert.equal(f.calls.length, 0);
  f.setTokenFail(true);
  await assert.rejects(
    () => f.complete(flow),
    (e) =>
      e.is(ErrRequestFailed) && e.code === "invalid_grant" && !e.message.includes("secret-ticket"),
  );
});

test("browser normal-session coordination rejects impersonation metadata", async () => {
  const f = fixture(),
    session = await f.complete(await f.begin());

  const registry = new BrowserSessions(f.client, {
    storage: {
      /** 提供长度测试数据 */
      get length() {
        return 0;
      },
      /** 返回项目 */
      getItem() {
        return null;
      },

      /** 设置项目 */
      setItem() {},
      /** 移除项目 */
      removeItem() {},
      /** 返回具有特定范围的存储键 */
      key() {
        return null;
      },
    },
    events: new EventTarget(),
  });

  assert.throws(() => registry.accept(session), failsWith(ErrSessionTokensUnverified));
  registry.close();
  session.forget();
});

test("pending cleanup is local and namespaces it away from login", async () => {
  const f = fixture(),
    flow = await f.begin();
  await f.client.forgetImpersonation(flow.state);
  await f.client.forgetImpersonation(flow.state);
  await assert.rejects(() => f.complete(flow), failsWith(ErrTransactionMissing));
  assert.equal(f.calls.length, 0);
});

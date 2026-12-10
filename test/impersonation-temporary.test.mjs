import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  Client,
  ErrImpersonationEnded,
  ErrImpersonationIdentityMismatch,
  ErrNetworkError,
  ErrNetworkTimeout,
  RequestError,
  SdkError,
  webCryptoAdapter,
} from "../dist/index.js";
import { failsWith } from "./helpers/issuer.mjs";

const issuer = "https://id.example.test";
const metadata = {
  issuer,
  authorization_endpoint: issuer + "/authorize",
  token_endpoint: issuer + "/token",
  userinfo_endpoint: issuer + "/userinfo",
  jwks_uri: issuer + "/keys",
  revocation_endpoint: issuer + "/revoke",
  end_session_endpoint: issuer + "/end_session",
};
const grant = {
  access_token: "support-access",
  issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
  token_type: "Bearer",
  expires_in: 300,
  scope: "openid",
};

/** 开启一个已验证的会话，该会话的后续个人资料请求是可控制的 */
async function supportSession() {
  const state = {
    now: Date.now(),
    profile: undefined,
    profiles: 0,
    revoked: 0,
  };

  const client = new Client({
    issuer,
    clientID: "support-client",
    redirectURI: "https://app.example.test/callback",
    crypto: webCryptoAdapter(webcrypto),
    /** 读取受控的协议时钟 */
    now: () => state.now,
    /** 回应支持端点并应用配置的个人资料结果 */
    transport: async (request) => {
      const path = new URL(request.url).pathname;

      if (path === "/revoke") state.revoked++;
      if (path !== "/userinfo") {
        const body = path === "/token" ? grant : metadata;
        return {
          status: 200,
          body: path === "/revoke" ? "" : JSON.stringify(body),
        };
      }
      state.profiles++;
      const outcome = await state.profile?.();
      const profile = { sub: "target", act: { sub: "actor" } };

      return outcome ?? { status: 200, body: JSON.stringify(profile) };
    },
  });

  const flow = await client.beginImpersonation({
    subject: "target",
    actor: "actor",
  });
  const session = await client.completeImpersonation(flow.state, "A".repeat(43));
  return { session, state };
}

test("a support session survives transport failures and explicitly temporary rejections", async () => {
  const outcomes = [
    [() => Promise.reject(new Error("connection reset")), failsWith(ErrNetworkError)],
    [() => Promise.reject(new SdkError(ErrNetworkTimeout)), failsWith(ErrNetworkTimeout)],
    [() => ({ status: 429, body: "{}" }), (e) => e.as(RequestError)?.status === 429],
    [() => ({ status: 503, body: "{}" }), (e) => e.as(RequestError)?.status === 503],
  ];

  for (const [outcome, matches] of outcomes) {
    const { session, state } = await supportSession();
    state.profile = outcome;
    await assert.rejects(session.userInfo(), matches);
    await assert.rejects(session.userInfo(), matches);

    state.profile = undefined;
    const profile = await session.userInfo();
    assert.equal(profile.sub, "target");
    assert.equal(profile.act.sub, "actor");
    await session.close();
    assert.equal(state.revoked, 1);
  }
});

test("a support session still ends on rejections that are not temporary", async () => {
  for (const status of [400, 401, 403, 500, 502]) {
    const { session, state } = await supportSession();
    state.profile = () => ({ status, body: "{}" });
    await assert.rejects(session.userInfo(), (error) => error.as(RequestError)?.status === status);

    state.profile = undefined;
    const requests = state.profiles;
    await assert.rejects(session.userInfo(), failsWith(ErrImpersonationEnded));
    assert.equal(state.profiles, requests);
    await session.close();
  }
});

test("a support session still ends on an identity change or a malformed profile", async () => {
  const changed = { sub: "target", act: { sub: "another-actor" } };
  const outcomes = [
    [() => ({ status: 200, body: JSON.stringify(changed) }), ErrImpersonationIdentityMismatch],
    [() => ({ status: 200, body: JSON.stringify({ sub: "target" }) }), undefined],
    [() => ({ status: 200, body: "not json" }), undefined],
  ];

  for (const [outcome, fault] of outcomes) {
    const { session, state } = await supportSession();
    state.profile = outcome;
    await assert.rejects(
      session.userInfo(),
      (error) => error instanceof SdkError && (!fault || error.is(fault)),
    );
    state.profile = undefined;
    await assert.rejects(session.userInfo(), failsWith(ErrImpersonationEnded));
  }
});

test("a temporary failure does not extend the session beyond its local deadline", async () => {
  const { session, state } = await supportSession();
  state.profile = () => ({ status: 503, body: "{}" });
  await assert.rejects(session.userInfo(), (e) => e.as(RequestError)?.status === 503);

  state.profile = undefined;
  state.now += 300001;
  const requests = state.profiles;
  await assert.rejects(session.userInfo(), failsWith(ErrImpersonationEnded));
  assert.equal(state.profiles, requests);
});

test("a temporary failure of the first verification still closes the new session", async () => {
  let revoked = 0;
  const client = new Client({
    issuer,
    clientID: "support-client",
    redirectURI: "https://app.example.test/callback",
    crypto: webCryptoAdapter(webcrypto),
    /** 在第一个个人资料请求失败的情况下进行撤销操作 */
    transport: async (request) => {
      const path = new URL(request.url).pathname;
      if (path === "/userinfo") return { status: 503, body: "{}" };
      if (path === "/revoke") revoked++;
      const body = path === "/token" ? grant : metadata;
      return {
        status: 200,
        body: path === "/revoke" ? "" : JSON.stringify(body),
      };
    },
  });

  const flow = await client.beginImpersonation({
    subject: "target",
    actor: "actor",
  });
  await assert.rejects(
    client.completeImpersonation(flow.state, "A".repeat(43)),
    (error) => error.as(RequestError)?.status === 503,
  );
  assert.equal(revoked, 1);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import {
  BrowserSessions,
  ErrSigningKeyUnknown,
  ErrRefreshAlreadyUsed,
  ErrRequestFailed,
  ErrTokenRecoveryBusy,
  ErrTokenRecoveryClosed,
  RequestError,
  SdkError,
  TokenVerificationError,
} from "../dist/index.js";
import {
  recoveryFixture,
  interruptVerification,
  restoreVerification,
  verificationGate,
  recoveryStorage,
} from "./helpers/token-recovery.mjs";

/** 从已发布的响应中捕获不透明的验证失败 */
async function verificationFailure(operation) {
  try {
    await operation;
  } catch (error) {
    assert.ok(error instanceof TokenVerificationError);
    return error;
  }
  assert.fail("issued response unexpectedly passed verification");
}

/** 匹配被拒绝的恢复操作的稳定故障类别 */
function recoveryFault(fault) {
  return (error) => error instanceof SdkError && error.is(fault);
}

/** 根据测试数据中的验证登录信息，创建一个浏览器会话 */
async function sessionFixture() {
  const fixture = recoveryFixture();
  const tokens = await fixture.login();
  const session = new BrowserSessions(fixture.client, {
    ...recoveryStorage(),
    /** 读取令牌验证所使用的相同协议时钟 */
    now: () => fixture.state.now,
  });
  session.accept(tokens);
  return { ...fixture, tokens, session };
}

test("refresh retries the retained response without replaying the consumed credential", async () => {
  const { client, state, login } = recoveryFixture();
  const original = await login();
  interruptVerification(state);
  const error = await verificationFailure(client.refresh(original));
  const deadline = state.requestedAt + 600000;
  assert.equal(error.context.operation, "token.verification");
  assert.equal(error.recovery, undefined);
  assert.ok(error.is(ErrRequestFailed));
  assert.ok(error.cause instanceof RequestError && error.cause.status === 503);

  for (const value of [original, { ...original }]) {
    await assert.rejects(client.refresh(value), recoveryFault(ErrRefreshAlreadyUsed));
  }
  const keyCalls = state.calls.filter((call) => call.path === "/keys").length;
  await assert.rejects(error.retry(), recoveryFault(ErrSigningKeyUnknown));
  assert.equal(state.calls.filter((call) => call.path === "/keys").length, keyCalls);
  assert.equal(state.exchanges, 2);

  // 在恢复保留的响应之前，先检查净化后的诊断信息
  for (const formatted of [
    String(error),
    JSON.stringify(error),
    inspect(error, { showHidden: true, depth: null }),
  ]) {
    assert.ok(!formatted.includes("private-refresh") && !formatted.includes("private-access"));
    assert.ok(!formatted.includes(state.lastResponse.id_token));
  }

  restoreVerification(state);
  const result = await error.retry();
  assert.equal(result.refreshToken, "private-refresh-2");
  assert.equal(result.claims.sub, original.claims.sub);
  assert.equal(result.expiresAt, deadline);
  assert.ok(client.isVerifiedTokenSet(result));
  assert.equal(state.exchanges, 2);
  await assert.rejects(error.retry(), recoveryFault(ErrTokenRecoveryClosed));
});

test("failed revocation retains the latest credential and permanently blocks verification", async () => {
  const { client, state, login } = recoveryFixture();
  const original = await login();
  interruptVerification(state);
  const error = await verificationFailure(client.refresh(original));
  state.revokeStatus = 503;
  const cleanup = await verificationFailure(error.revoke());
  assert.equal(cleanup.context.operation, "token.revoke");
  await assert.rejects(cleanup.retry(), recoveryFault(ErrTokenRecoveryClosed));

  state.revokeStatus = 200;
  await cleanup.revoke();
  await error.revoke();
  const revocations = state.calls.filter((call) => call.path === "/revoke");
  assert.equal(revocations.length, 2);
  assert.ok(
    revocations.every(
      (call) => new URLSearchParams(call.body).get("token") === "private-refresh-2",
    ),
  );
  assert.equal(state.exchanges, 2);
  await assert.rejects(error.retry(), recoveryFault(ErrTokenRecoveryClosed));
});

test("forget discards credentials and prevents an in-flight retry from publishing", async () => {
  const { client, state, login } = recoveryFixture();
  const original = await login();
  interruptVerification(state);
  const error = await verificationFailure(client.refresh(original));
  restoreVerification(state);
  const gate = verificationGate();
  state.onVerify = gate.wait;
  const checking = error.retry();
  await gate.entered;
  error.forget();
  gate.release();

  await assert.rejects(checking, recoveryFault(ErrTokenRecoveryClosed));
  await assert.rejects(error.retry(), recoveryFault(ErrTokenRecoveryClosed));
  await assert.rejects(error.revoke(), recoveryFault(ErrTokenRecoveryClosed));
  assert.equal(state.calls.filter((call) => call.path === "/revoke").length, 0);
  assert.equal(state.exchanges, 2);
});

test("concurrent retry and revocation cannot publish the retained credential", async () => {
  const { client, state, login } = recoveryFixture();
  const original = await login();
  interruptVerification(state);
  const error = await verificationFailure(client.refresh(original));
  restoreVerification(state);
  const gate = verificationGate();
  state.onVerify = gate.wait;
  const checking = error.retry();
  await gate.entered;
  await assert.rejects(error.retry(), recoveryFault(ErrTokenRecoveryBusy));
  await assert.rejects(error.revoke(), recoveryFault(ErrTokenRecoveryBusy));
  gate.release();
  await assert.rejects(checking, recoveryFault(ErrTokenRecoveryClosed));

  await error.revoke();
  assert.equal(state.exchanges, 2);
  assert.equal(state.calls.filter((call) => call.path === "/revoke").length, 1);
});

for (const failure of ["subject", "signature", "hash", "expiry"]) {
  test(`retained ${failure} failure never becomes a verified session`, async () => {
    const { client, state, login } = recoveryFixture();
    const original = await login();
    if (failure === "subject") state.claims = { sub: "another-account" };
    if (failure === "signature") state.badSignature = true;
    if (failure === "hash") state.claims = { at_hash: "wrong-hash" };
    if (failure === "expiry")
      state.claims = {
        iat: state.now / 1000 - 1000,
        exp: state.now / 1000 - 100,
      };
    const error = await verificationFailure(client.refresh(original));
    state.claims = {};
    state.badSignature = false;
    await verificationFailure(error.retry());
    assert.equal(state.exchanges, 2);
    await error.revoke();
  });
}

test("native login can claim the same result once signing keys are available again", async () => {
  const { client, state } = recoveryFixture();
  const { transactionID } = await client.beginMiniLogin("connection", "platform-code");
  state.keyStatus = 503;
  await assert.rejects(
    client.pollMiniLogin(transactionID),
    (error) => error instanceof RequestError && error.status === 503,
  );
  assert.equal(
    state.calls.some((call) => call.path === "/native/v1/result"),
    false,
  );
  assert.equal(state.exchanges, 0);

  state.keyStatus = 200;
  state.now += 10001;
  const result = await client.pollMiniLogin(transactionID);
  assert.equal(result.status, "complete");
  assert.equal(result.tokens.claims.nonce, state.nonce);
  assert.equal(state.calls.filter((call) => call.path === "/native/v1/result").length, 1);
  assert.equal(state.exchanges, 1);
});

for (const flow of ["browser", "native"]) {
  test(`${flow} login recovers the original nonce-bound response`, async () => {
    const fixture = recoveryFixture();
    interruptVerification(fixture.state);
    let operation;
    if (flow === "browser") operation = fixture.login();
    else {
      const transaction = await fixture.client.beginMiniLogin("connection", "platform-code");
      operation = fixture.client.pollMiniLogin(transaction.transactionID);
    }
    const error = await verificationFailure(operation);
    restoreVerification(fixture.state);
    const result = await error.retry();
    assert.equal(result.claims.nonce, fixture.state.nonce);
    assert.equal(result.refreshToken, "private-refresh-1");
    assert.equal(fixture.state.exchanges, 1);
    assert.ok(fixture.client.isVerifiedTokenSet(result));
  });
}

test("browser sessions resume verification and replace tokens atomically", async () => {
  const { client, state, tokens, session } = await sessionFixture();
  interruptVerification(state);
  await verificationFailure(session.refresh());
  assert.equal(session.tokens, tokens);
  restoreVerification(state);
  const result = await session.refresh();
  assert.equal(session.tokens, result);
  assert.ok(client.isVerifiedTokenSet(result));
  assert.equal(result.refreshToken, "private-refresh-2");
  assert.equal(state.exchanges, 2);
  session.close();
});

for (const ending of ["clear", "close", "frontchannel"]) {
  test(`browser ${ending} prevents pending verification from restoring login`, async () => {
    const { state, session, frontchannel, issuer } = await sessionFixture();
    interruptVerification(state);
    const error = await verificationFailure(session.refresh());
    restoreVerification(state);
    const gate = verificationGate();
    state.onVerify = gate.wait;
    const checking = session.refresh();
    await gate.entered;
    if (ending === "frontchannel") {
      session.handleFrontchannel(
        frontchannel + "?" + new URLSearchParams({ iss: issuer, sid: "original-session" }),
      );
    } else session[ending]();
    gate.release();

    await assert.rejects(checking, recoveryFault(ErrTokenRecoveryClosed));
    await assert.rejects(error.retry(), recoveryFault(ErrTokenRecoveryClosed));
    assert.equal(session.tokens, undefined);
    assert.equal(state.exchanges, 2);
    session.close();
  });
}

test("replacing a browser session invalidates its pending verification", async () => {
  const fixture = await sessionFixture();
  fixture.state.sid = "replacement-session";
  const replacement = await fixture.login();
  fixture.state.sid = "original-session";
  interruptVerification(fixture.state);
  const error = await verificationFailure(fixture.session.refresh());
  restoreVerification(fixture.state);
  const gate = verificationGate();
  fixture.state.onVerify = gate.wait;
  const checking = fixture.session.refresh();
  await gate.entered;
  fixture.session.accept(replacement);
  gate.release();

  await assert.rejects(checking, recoveryFault(ErrTokenRecoveryClosed));
  await assert.rejects(error.retry(), recoveryFault(ErrTokenRecoveryClosed));
  assert.equal(fixture.session.tokens, replacement);
  assert.equal(fixture.state.exchanges, 3);
  fixture.session.close();
});

test("login recovery retains the original nonce requirement", async () => {
  const fixture = recoveryFixture();
  fixture.state.claims = { nonce: "another-login" };
  const error = await verificationFailure(fixture.login());
  fixture.state.claims = {};
  await verificationFailure(error.retry());
  assert.equal(fixture.state.exchanges, 1);
  await error.revoke();
});

for (const entry of [
  "../dist/cjs/index.js",
  "../dist/native/index.js",
  "../dist/native/index.mjs",
]) {
  test(`credential recovery is available through ${entry}`, async () => {
    const imported = await import(entry);
    const sdk = imported.default ?? imported;
    const { client, state, login } = recoveryFixture(sdk.Client);
    const original = await login();
    interruptVerification(state);
    let pending;
    await assert.rejects(client.refresh(original), (error) => {
      assert.ok(error instanceof sdk.TokenVerificationError);
      pending = error;
      return true;
    });
    restoreVerification(state);
    const result = await pending.retry();
    assert.ok(client.isVerifiedTokenSet(result));
    assert.equal(result.refreshToken, "private-refresh-2");
    assert.equal(state.exchanges, 2);
  });
}

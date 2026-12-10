// 用于一次性核心签发方的 Private-pipe 合规性检测工具
import assert from "node:assert/strict";
import { createInterface } from "node:readline";
import { webcrypto } from "node:crypto";
import {
  BrowserSessions,
  Client,
  ErrRefreshAlreadyUsed,
  ErrSessionMissing,
  RequestError,
  SdkError,
  webCryptoAdapter,
} from "../dist/index.js";
import { recoveryStorage } from "./helpers/token-recovery.mjs";

/** 匹配经过清理的公共签发方拒绝信息 */
function rejection(status, code) {
  return (error) => error instanceof RequestError && error.status === status && error.code === code;
}

/** 创建了一个由签发方管理的传输层，并统计了实际的令牌交换次数 */
function tokenFailureClient() {
  const dial = process.env.CERUNITE_PROBE_DIAL;
  assert.match(dial, /^127\.0\.0\.1:\d+$/);
  const calls = { exchanges: 0 };

  const client = new Client({
    issuer: "http://localhost:8080",
    clientID: process.env.CERUNITE_PROBE_CLIENT,
    redirectURI: process.env.CERUNITE_PROBE_REDIRECT,
    allowLocalHTTP: true,
    crypto: webCryptoAdapter(webcrypto),

    /** 仅将测试数据签发方路由到其独立的监听端 */
    async transport({ url, method, headers, body }) {
      const target = new URL(url);
      assert.equal(target.origin, "http://localhost:8080");
      if (target.pathname === "/oauth/token") calls.exchanges++;
      target.host = dial;

      const response = await fetch(target, {
        method,
        headers,
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(10000),
      });
      return { status: response.status, body: await response.text() };
    },
  });

  return { client, calls };
}

/** 完成验证后的登录，并等待核心测试数据策略发生变化 */
async function tokenFailureLogin(client) {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const input = lines[Symbol.asyncIterator]();
  const authorisationURL = await client.beginLogin({
    scopes: ["openid", "profile", "offline_access"],
  });
  process.stdout.write(JSON.stringify({ authorisation_url: authorisationURL }) + "\n");
  const callback = (await input.next()).value;
  assert.ok(typeof callback === "string" && callback.length <= 16384);
  const completion = await client.completeLogin(JSON.parse(callback).callback);
  const tokens = completion.tokens;
  process.stdout.write(JSON.stringify({ ready: true }) + "\n");
  assert.equal(JSON.parse((await input.next()).value).ready, true);

  return { tokens, lines };
}

/** 检查并丢弃了浏览器的权限以及已消耗的凭据保护机制 */
async function verifyTerminalSession(client, tokens, calls) {
  // 会话所有权必须在没有第二次刷新请求的情况下丢弃被拒绝的权限
  const session = new BrowserSessions(client, recoveryStorage());
  session.accept(tokens);
  await assert.rejects(session.userInfo(), rejection(401, "invalid_token"));
  assert.equal(session.tokens, undefined);
  session.accept(tokens);
  await assert.rejects(session.refresh(), rejection(400, "invalid_grant"));
  assert.equal(session.tokens, undefined);
  await assert.rejects(
    session.refresh(),
    (error) => error instanceof SdkError && error.is(ErrSessionMissing),
  );
  await assert.rejects(
    client.refresh(tokens),
    (error) => error instanceof SdkError && error.is(ErrRefreshAlreadyUsed),
  );
  assert.equal(calls.exchanges, 2);
  session.close();
}

/** 对一次性核心签发方进行公共故障检查 */
async function run() {
  const { client, calls } = tokenFailureClient();
  const { tokens, lines } = await tokenFailureLogin(client);
  try {
    await verifyTerminalSession(client, tokens, calls);
    process.stdout.write(JSON.stringify({ success: true }) + "\n");
  } finally {
    lines.close();
  }
}

run().catch(() => {
  process.stderr.write("SDK token failure probe failed\n");
  process.exitCode = 1;
});

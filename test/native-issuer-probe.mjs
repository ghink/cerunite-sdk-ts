// 检查原生包是否包含一次性后端测试数据，无需记录管道值
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
const require = createRequire(import.meta.url);
const { Client, miniCryptoAdapter } = require("../dist/native/index.js");
/** 检查最新的操作状态 */
const check = (value) => {
  if (!value) throw new Error("native probe failed");
};
try {
  const dial = process.env.CERUNITE_PROBE_DIAL;
  check(/^127\.0\.0\.1:\d+$/.test(dial));
  const client = new Client({
    issuer: "http://localhost:8080",
    clientID: process.env.CERUNITE_PROBE_CLIENT,
    redirectURI: process.env.CERUNITE_PROBE_REDIRECT,
    allowLocalHTTP: true,
    crypto: miniCryptoAdapter(async (size) => new Uint8Array(randomBytes(size))),
    /** 仅将测试数据签发方路由到其独立的监听端 */
    transport: async ({ url, method, headers, body }) => {
      const target = new URL(url);
      check(target.origin === "http://localhost:8080");
      target.host = dial;
      const r = await fetch(target, {
        method,
        headers,
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(10000),
      });
      return { status: r.status, body: await r.text() };
    },
  });
  /** 开始请求的操作 */
  const begin = () =>
    client.beginMiniLogin(
      process.env.CERUNITE_PROBE_CONNECTION,
      randomBytes(32).toString("base64url"),
      ["openid", "profile", "offline_access"],
    );
  const cancelled = await begin();
  check(cancelled.status === "pending");
  await client.cancelMiniLogin(cancelled.transactionID);
  let failed = false;
  try {
    await client.pollMiniLogin(cancelled.transactionID);
  } catch {
    failed = true;
  }
  check(failed);
  const flow = await begin();
  check((await client.pollMiniLogin(flow.transactionID)).status === "pending");
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  process.stdout.write(JSON.stringify({ status: flow.status }) + "\n");
  let approved = false,
    signal;
  for await (const line of input) {
    check(line.length <= 512);
    signal = JSON.parse(line);
    approved = true;
    input.close();
    break;
  }
  check(approved);
  let view = await client.miniInteraction(flow.transactionID, {
    action: "send_code",
    identifier: signal.identifier,
  });
  view = await client.miniInteraction(flow.transactionID, {
    action: "verify_code",
    challenge_id: view.challenge_id,
    code: signal.code,
  });
  check(view.step === "confirm_link");
  await client.miniInteraction(flow.transactionID, {
    action: "confirm_link",
    confirmation_token: view.confirmation_token,
  });
  const result = await client.pollMiniLogin(flow.transactionID);
  check(result.status === "complete" && typeof result.tokens.claims.sub === "string");
  const subject = result.tokens.claims.sub;
  check((await client.userInfo(result.tokens)).sub === subject);
  failed = false;
  try {
    await client.pollMiniLogin(flow.transactionID);
  } catch {
    failed = true;
  }
  check(failed);
  const renewed = await client.refresh(result.tokens);
  check(renewed.refreshToken && renewed.refreshToken !== result.tokens.refreshToken);
  check(renewed.claims.sub === subject);
  await client.revoke(renewed);
  failed = false;
  try {
    await client.userInfo(renewed);
  } catch {
    failed = true;
  }
  check(failed);
  const returning = await begin();
  check(returning.status === "ready");
  const again = await client.pollMiniLogin(returning.transactionID);
  check(again.status === "complete" && again.tokens.claims.sub === subject);
  await client.revoke(again.tokens);
  process.stdout.write(
    JSON.stringify({
      subject,
      verified_claims: true,
      refreshed: true,
      revoked: true,
    }) + "\n",
  );
} catch {
  process.stderr.write("SDK native protocol probe failed\n");
  process.exitCode = 1;
}

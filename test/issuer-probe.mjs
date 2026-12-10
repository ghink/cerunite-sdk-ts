// 在独立子进程中为临时后端集成测试运行协议探针
// 不输出或持久化工单凭证、校验码或访问令牌
import { createInterface } from "node:readline";
import { webcrypto } from "node:crypto";
import { Client, webCryptoAdapter, fetchTransport } from "../dist/index.js";

try {
  const dial = process.env.CERUNITE_PROBE_DIAL;
  if (!/^127\.0\.0\.1:\d+$/.test(dial)) throw new Error();
  const client = new Client({
    issuer: "http://localhost:8080",
    clientID: process.env.CERUNITE_PROBE_CLIENT,
    redirectURI: "https://sdk.example.test/callback",
    crypto: webCryptoAdapter(webcrypto),
    transport: fetchTransport((url, options) => {
      const target = new URL(url);
      if (target.origin !== "http://localhost:8080") throw new Error();
      target.host = dial;
      return fetch(target, options);
    }),
    allowLocalHTTP: true,
  });
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const flow = await client.beginImpersonation({
    subject: process.env.CERUNITE_PROBE_SUBJECT,
    actor: process.env.CERUNITE_PROBE_ACTOR,
    scopes: ["openid", "profile"],
  });
  process.stdout.write(JSON.stringify({ code_challenge: flow.codeChallenge }) + "\n");
  for await (const line of input) {
    if (line.length > 8192) throw new Error();
    const session = await client.completeImpersonation(flow.state, JSON.parse(line).ticket);
    await session.userInfo();
    await session.close();
    let rejected = false;
    try {
      await session.userInfo();
    } catch {
      rejected = true;
    }
    if (!rejected) throw new Error();
    process.stdout.write(
      JSON.stringify({
        subject: session.info.subject,
        actor: session.info.actor,
        revoked: true,
      }) + "\n",
    );
    input.close();
    break;
  }
} catch {
  process.stderr.write("SDK protocol probe failed\n");
  process.exitCode = 1;
}

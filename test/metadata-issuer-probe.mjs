// 针对一次性真实后端的私有管道探针，不用于生产环境
import { createInterface } from "node:readline";
import { webcrypto } from "node:crypto";
import { Client, webCryptoAdapter } from "../dist/index.js";
try {
  const dial = process.env.CERUNITE_PROBE_DIAL;
  if (!/^127\.0\.0\.1:\d+$/.test(dial)) throw new Error();
  const client = new Client({
    issuer: "http://localhost:8080",
    clientID: process.env.CERUNITE_PROBE_CLIENT,
    redirectURI: process.env.CERUNITE_PROBE_REDIRECT,
    allowLocalHTTP: true,
    crypto: webCryptoAdapter(webcrypto),
    /** 仅将测试数据签发方路由到其独立的监听端 */
    transport: async ({ url, method, headers, body }) => {
      const target = new URL(url);
      if (target.origin !== "http://localhost:8080") throw new Error();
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
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const authorisationURL = await client.beginLogin({
    scopes: ["openid", "profile", "offline_access"],
  });
  process.stdout.write(JSON.stringify({ authorisation_url: authorisationURL }) + "\n");
  for await (const line of lines) {
    if (line.length > 16384) throw new Error();
    const { tokens } = await client.completeLogin(JSON.parse(line).callback);
    const profile = await client.userInfo(tokens);
    const rotated = await client.refresh(tokens);
    await client.userInfo(rotated);
    await client.revoke(rotated);
    let rejected = false;
    try {
      await client.userInfo(rotated);
    } catch {
      rejected = true;
    }
    if (!rejected) throw new Error();
    process.stdout.write(
      JSON.stringify({ subject: profile.sub, refreshed: true, revoked: true }) + "\n",
    );
    lines.close();
    break;
  }
} catch {
  process.stderr.write("SDK metadata probe failed\n");
  process.exitCode = 1;
}

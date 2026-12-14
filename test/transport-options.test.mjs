import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ErrInputInvalid,
  ErrNetworkError,
  ErrNetworkTimeout,
  ErrRateLimited,
  ErrRefreshUncertain,
  ErrResponseEncodingInvalid,
  ErrResponseTooLarge,
  RequestError,
  SdkError,
  browserClient,
  fetchTransport,
} from "../dist/index.js";
import { wechatClient, wechatTransport } from "../dist/mini.js";
import { failsWith, fixture } from "./helpers/issuer.mjs";

const issuer = "https://passport.example.test";
const request = { url: issuer + "/oauth/token", method: "POST", headers: {} };

test("the browser transport classifies malformed UTF-8 as a response failure", async () => {
  const transport = fetchTransport(async () => new Response(new Uint8Array([0xc3, 0x28])));
  await assert.rejects(
    transport(request),
    (error) => error.is(ErrResponseEncodingInvalid) && !error.is(ErrNetworkError),
  );
});

/** 创建一条微信桥梁，其请求由指定的处理程序响应 */
function bridge(respond) {
  const timeouts = [];
  return {
    timeouts,
    /** 报告支持的基库版本 */
    getAppBaseInfo: () => ({ SDKVersion: "3.2.2" }),
    /** 报告支持的设备平台 */
    getDeviceInfo: () => ({ platform: "ios" }),
    /** 接受随机值请求但不进行回应 */
    getRandomValues() {},
    /** 记录原生截止日期，并在发现标头后给出答案 */
    request(options) {
      timeouts.push(options.timeout);
      return {
        /** 向待处理的请求报告取消情况 */
        abort: () => options.fail(),
        /** 在重定向观察器已注册之后给出答案 */
        onHeadersReceived: () => respond?.(options),
      };
    },
  };
}

/** 将文本编码为原生响应所携带的二进制数据 */
function bytes(text) {
  return new TextEncoder().encode(text).buffer;
}

test("the browser transport uses a ten second deadline unless one is configured", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  /** 等待传输层终止请求 */
  const pending = (_, options) =>
    new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(new Error("aborted")));
    });

  for (const [options, deadline] of [
    [undefined, 10000],
    [{ timeoutMs: 30000 }, 30000],
    [{ timeoutMs: 1000 }, 1000],
  ]) {
    const sending = fetchTransport(pending, options)(request);
    let settled = false;
    sending.catch(() => (settled = true));
    t.mock.timers.tick(deadline - 1);
    await Promise.resolve();
    assert.equal(settled, false);

    t.mock.timers.tick(1);
    await assert.rejects(sending, (error) => {
      assert.ok(error.is(ErrNetworkTimeout));
      assert.equal(error.context.operation, "browser.request");
      assert.equal(error.cause.name, "TimeoutError");
      return true;
    });
  }
});

test("built-in transports reject a deadline outside one second to two minutes", () => {
  for (const timeoutMs of [0, 999, 120001, 1500.5, NaN, "5000", null]) {
    for (const create of [
      () => fetchTransport(fetch, { timeoutMs }),
      () => wechatTransport(bridge(), issuer, false, { timeoutMs }),
      () =>
        wechatClient({ issuer, clientID: "c", redirectURI: issuer + "/cb" }, bridge(), {
          timeoutMs,
        }),
    ])
      assert.throws(create, (error) => {
        assert.ok(error instanceof SdkError && error.is(ErrInputInvalid));
        assert.equal(error.context.resourceID, "timeoutMs");
        return true;
      });
  }
});

test("the WeChat transport applies its configured deadline to the native request", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const api = bridge();
  const sending = wechatTransport(api, issuer, false, { timeoutMs: 25000 })(request);
  await Promise.resolve();
  assert.deepEqual(api.timeouts, [25000]);

  t.mock.timers.tick(24999);
  let settled = false;
  sending.catch(() => (settled = true));
  await Promise.resolve();
  assert.equal(settled, false);
  t.mock.timers.tick(1);
  await assert.rejects(sending, failsWith(ErrNetworkTimeout));
});

test("transports forward cache policy and retry guidance through an allowlist", async () => {
  // 在每个传输层上，使用相同的缓存和重试机制来处理相同的元数据
  const date = "Thu, 01 Jan 2026 00:00:00 GMT";
  const headers = {
    "Retry-After": "7",
    "Cache-Control": "max-age=600",
    "cache-control": "no-store",
    Age: "55",
    Date: date,
    Expires: date,
    "Set-Cookie": "sid=private",
    "X-Other": "1",
  };
  const browser = fetchTransport(async () => new Response("{}", { status: 429, headers }));
  const api = bridge((options) =>
    options.success({ statusCode: 429, header: headers, data: bytes("{}") }),
  );

  for (const transport of [browser, wechatTransport(api, issuer)]) {
    assert.deepEqual(await transport(request), {
      status: 429,
      body: "{}",
      headers: {
        "retry-after": "7",
        "cache-control": "max-age=600, no-store",
        age: "55",
        date,
        expires: date,
      },
    });
  }

  // 当任何字段格式不正确或组合值过长时，拒绝缓存原生元数据
  for (const value of [false, "x".repeat(4096)]) {
    const native = bridge((options) =>
      options.success({
        statusCode: 200,
        header: { "Cache-Control": "max-age=60", "cache-control": value },
        data: bytes("{}"),
      }),
    );
    assert.equal(
      (await wechatTransport(native, issuer)(request)).headers["cache-control"],
      "no-store",
    );
  }
  const plain = fetchTransport(async () => new Response("{}"));
  assert.equal((await plain(request)).headers, undefined);
});

test("issuer failures retain recognised endpoint codes and discard unknown text", () => {
  for (const [status, code] of [
    [500, "server_error"],
    [400, "unsupported_grant_type"],
  ]) {
    const failure = new RequestError(status, JSON.stringify({ error: code }));
    assert.equal(failure.code, code);
    assert.equal(failure.withContext({ operation: "token.exchange" }).code, code);
  }
  assert.equal(new RequestError(400, '{"error":"private issuer text"}').code, undefined);
});

test("an issuer rejection exposes its bounded retry delay", async () => {
  const cases = [
    [{ "retry-after": "12" }, 12],
    [{ "retry-after": "999999" }, 86400],
    [{ "retry-after": "soon" }, undefined],
    [undefined, undefined],
  ];

  for (const [headers, expected] of cases) {
    const f = fixture();
    await f.begin();
    const tokens = await f.complete();
    f.setResponse((sent) =>
      sent.url.endsWith("/oauth/token")
        ? { status: 429, body: '{"error":"temporarily_unavailable"}', headers }
        : undefined,
    );

    await assert.rejects(f.client.refresh(tokens), (error) => {
      assert.ok(error instanceof RequestError && error.is(ErrRateLimited));
      assert.equal(error.retryAfter, expected);
      assert.equal(error.withContext({ operation: "retry" }).retryAfter, expected);
      assert.equal(error.toJSON().retry_after, expected);
      return true;
    });
  }
});

test("a categorised transport failure keeps its category and gains the operation", async () => {
  for (const fault of [ErrNetworkTimeout, ErrResponseTooLarge]) {
    const f = fixture();
    await f.begin();
    const tokens = await f.complete();
    const thrown = new SdkError(fault, { operation: "browser.request" });
    f.setResponse((sent) => {
      if (sent.url.endsWith("/userinfo")) throw thrown;
    });

    await assert.rejects(f.client.userInfo(tokens), (error) => {
      assert.equal(error.fault.key, fault.key);
      assert.equal(error.toJSON().key, fault.key);
      assert.equal(error.context.operation, "userinfo.read");
      assert.equal(error.cause, thrown);
      assert.equal(error.is(ErrNetworkError), false);
      return true;
    });
  }

  // 未分类的失败仍属于具有私人原因的网络故障
  const f = fixture();
  await f.begin();
  const tokens = await f.complete();
  const cause = new TypeError("fetch failed");
  f.setResponse((sent) => {
    if (sent.url.endsWith("/oauth/token")) throw cause;
  });
  await assert.rejects(f.client.refresh(tokens), (error) => {
    assert.ok(error.is(ErrRefreshUncertain) && error.is(ErrNetworkError));
    assert.equal(error.cause.cause, cause);
    return true;
  });
});

test("the browser client accepts a replacement transport", async (t) => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: { length: 0 },
  });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, "sessionStorage", descriptor);
    else delete globalThis.sessionStorage;
  });
  const sent = [];
  const client = browserClient({
    issuer,
    clientID: "client",
    redirectURI: "https://app.example.test/callback",
    /** 记录每个请求并拒绝它 */
    transport: async (outgoing) => {
      sent.push(outgoing.url);
      return { status: 503, body: "{}" };
    },
  });

  await assert.rejects(client.discover(), (error) => error.as(RequestError)?.status === 503);
  assert.deepEqual(sent, [issuer + "/.well-known/openid-configuration"]);
});

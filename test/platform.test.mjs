import {
  ErrEndpointUntrusted,
  ErrIssuerInvalid,
  ErrPlatformCodeInvalid,
  ErrRequestHeaderInvalid,
  ErrResponseInvalid,
  ErrResponseEncodingInvalid,
  ErrNetworkError,
  ErrNetworkTimeout,
  ErrPlatformLoginFailed,
  ErrPlatformLoginTimeout,
  ErrRedirectForbidden,
  ErrResponseTooLarge,
  ErrSecureRandomFailed,
  ErrSecureRandomTimeout,
  ErrWechatRedirectControlUnavailable,
  SdkError,
} from "../dist/index.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { failsWith } from "./helpers/issuer.mjs";
import {
  wechatTransport,
  wechatLoginCode,
  alipayLoginCode,
  wechatRandomBytes,
  wechatClient,
} from "../dist/mini.js";

const issuer = "https://passport.example.test";
const request = {
  url: issuer + "/native/v1/login",
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: '{"platform_code":"secret"}',
};
/** 提供字节测试数据 */
const bytes = (text) => new TextEncoder().encode(text).buffer;
/** 提供桥梁测试数据 */
function bridge({ version = "3.2.2", platform = "ios", run = () => {} } = {}) {
  let calls = 0,
    aborted = 0;

  return {
    api: {
      /** 报告配置的基础库版本 */
      getAppBaseInfo: () => ({ SDKVersion: version }),
      /** 报告配置的设备平台 */
      getDeviceInfo: () => ({ platform }),
      /** 向配置的服务发送有边界的请求 */
      request(options) {
        calls++;

        return {
          /** 取消待处理的平台请求 */
          abort() {
            aborted++;

            options.fail({ errMsg: "native secret" });
          },
          /** 提供接收到的标头测试数据 */
          onHeadersReceived(callback) {
            run(options, callback);
          },
        };
      },
    },
    /** 提供测试数据调用 */
    get calls() {
      return calls;
    },
    /** 提供了被中止的测试数据 */
    get aborted() {
      return aborted;
    },
  };
}

test("WeChat HTTP sends raw native data and preserves non-2xx without cookies or redirects", async () => {
  for (const platform of ["ios", "android", "devtools"]) {
    const b = bridge({
      platform,
      /** 执行操作并更新可见结果 */
      run(options, headers) {
        assert.equal(options.redirect, "manual");
        assert.equal(options.responseType, "arraybuffer");
        assert.equal(options.dataType, "text");
        assert.equal(options.enableCache, false);
        assert.equal(options.timeout, 10000);
        assert.equal(options.data, request.body);
        assert.deepEqual(options.header, request.headers);
        headers({ header: { "Content-Length": "34" } }); // 开发者工具可能不返回 statusCode
        options.success({
          statusCode: 401,
          header: {},
          data: bytes('{"error":"invalid_grant","msg":"错"}'),
        });
      },
    });

    const result = await wechatTransport(b.api, issuer)(request);
    assert.equal(result.status, 401);
    assert.equal(JSON.parse(result.body).msg, "错");
    assert.equal(b.aborted, 0);
  }
});

test("unsupported native runtimes fail before sending platform codes", async () => {
  for (const version of ["3.2.1", "2.99.99", "3.2.2-beta", "garbage", ""]) {
    const b = bridge({ version });
    assert.throws(
      () => wechatTransport(b.api, issuer),
      failsWith(ErrWechatRedirectControlUnavailable),
    );
    assert.equal(b.calls, 0);
  }
  for (const platform of ["windows", "mac", "linux", "unknown", ""]) {
    const b = bridge({ version: "9.0.0", platform });
    assert.throws(
      () => wechatTransport(b.api, issuer),
      failsWith(ErrWechatRedirectControlUnavailable),
    );
    assert.equal(b.calls, 0);
  }

  // 在发起任何本地请求之前，拒绝外部目标和禁止的标头
  const b = bridge();
  const send = wechatTransport(b.api, issuer);

  for (const url of [
    "https://evil.example/native",
    "https://user:pass@passport.example.test/x",
    issuer + "/x#fragment",
  ])
    await assert.rejects(send({ ...request, url }), failsWith(ErrEndpointUntrusted));
  for (const headers of [
    { Cookie: "sid=secret" },
    { Origin: issuer },
    { Referer: issuer },
    { Host: "elsewhere" },
    { Authorization: "Bearer\r\nCookie: secret" },
  ])
    await assert.rejects(send({ ...request, headers }), failsWith(ErrRequestHeaderInvalid));

  assert.equal(b.calls, 0);
  assert.throws(
    () => wechatTransport(b.api, "http://passport.example.test", true),
    failsWith(ErrIssuerInvalid),
  );
  assert.throws(() => wechatTransport(b.api, issuer + "/nested"), failsWith(ErrIssuerInvalid));
});

test("redirect header events abort before success or fail; response redirects also fail closed", async () => {
  for (const response of [
    { statusCode: 307, header: {} },
    { header: { Location: "https://evil.test" } },
    { statusCode: 200, header: { location: "https://evil.test" } },
  ]) {
    const b = bridge({
      /** 执行操作并更新可见结果 */
      run(options, headers) {
        headers(response);
        options.success({ statusCode: 200, header: {}, data: bytes("secret") });
      },
    });
    await assert.rejects(
      wechatTransport(b.api, issuer)(request),
      (error) => error instanceof SdkError && error.is(ErrRedirectForbidden),
    );
    assert.equal(b.aborted, 1);
  }

  const b = bridge({
    /** 执行操作并更新可见结果 */
    run(options) {
      options.success({ statusCode: 302, header: {}, data: bytes("") });
    },
  });
  await assert.rejects(wechatTransport(b.api, issuer)(request), failsWith(ErrRedirectForbidden));
  assert.equal(b.aborted, 1);
});

const unacceptableResponses = [
  [
    {
      statusCode: 200,
      header: { "content-length": "1048577" },
      data: bytes("small"),
    },
    ErrResponseTooLarge,
  ],
  [{ statusCode: 200, header: {}, data: new ArrayBuffer(1048577) }, ErrResponseTooLarge],
  [
    {
      statusCode: 200,
      header: {},
      data: new Uint8Array([0xc0, 0x80]).buffer,
    },
    ErrResponseEncodingInvalid,
  ],
  [{ statusCode: 200, header: {}, data: "pre-parsed body" }, ErrResponseInvalid],
];

test("native responses have an early length guard, final byte bound and strict UTF-8", async () => {
  for (const [result, error] of unacceptableResponses) {
    const b = bridge({
      /** 返回过大的或畸形的响应 */
      run(options) {
        options.success(result);
      },
    });
    await assert.rejects(
      wechatTransport(b.api, issuer)(request),
      (failure) => failure instanceof SdkError && failure.is(error),
    );
    assert.equal(b.aborted, 1);
  }

  // 一旦标头事件声明了过大的主体，立即中止
  const b = bridge({
    /** 执行操作并更新可见结果 */
    run(_options, headers) {
      headers({ header: { "Content-Length": 1048577 } });
    },
  });
  await assert.rejects(wechatTransport(b.api, issuer)(request), failsWith(ErrResponseTooLarge));
  assert.equal(b.aborted, 1);
});

test("native deadline aborts and late callbacks cannot change the result", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let late;
  const b = bridge({
    /** 执行操作并更新可见结果 */
    run(options) {
      late = options;
    },
  });
  const pending = wechatTransport(b.api, issuer)(request);
  const checked = assert.rejects(
    pending,
    (error) => error instanceof SdkError && error.is(ErrNetworkTimeout),
  );
  t.mock.timers.tick(10000);
  await checked;
  late.success({ statusCode: 200, header: {}, data: bytes("secret") });
  assert.equal(b.aborted, 1);
});

test("native exceptions are sanitised and incomplete request bridges are rejected", async () => {
  const api = bridge().api;
  api.request = () => {
    throw new Error("platform_code=secret");
  };
  await assert.rejects(
    wechatTransport(api, issuer)(request),
    (error) => error instanceof SdkError && error.is(ErrNetworkError),
  );
  api.request = (options) => {
    options.success({ statusCode: 200, header: {}, data: bytes("unexpected") });
    return {
      /** 取消待处理的平台请求 */
      abort() {},
    };
  };

  await assert.rejects(
    wechatTransport(api, issuer)(request),
    (error) => error instanceof SdkError && error.is(ErrWechatRedirectControlUnavailable),
  );
  const malformed = bridge({
    /** 执行操作并更新可见结果 */
    run(options) {
      options.success({
        statusCode: 200,
        /** 提供标头测试数据 */
        get header() {
          throw new Error("platform_code=secret");
        },
        data: bytes(""),
      });
    },
  });

  await assert.rejects(
    wechatTransport(malformed.api, issuer)(request),
    (error) => error instanceof SdkError && error.is(ErrResponseInvalid),
  );
});

test("platform login bridges obtain only fresh code and sanitise all failures", async () => {
  assert.equal(
    await wechatLoginCode({
      /** 开始平台登录 */
      login(options) {
        assert.equal(options.timeout, 10000);
        options.success({ code: "wechat-code" });
      },
    }),
    "wechat-code",
  );
  assert.equal(
    await alipayLoginCode({
      /** 返回认证码 */
      getAuthCode(options) {
        assert.equal(options.scopes, "auth_base");
        options.success({ authCode: "alipay-code" });
      },
    }),
    "alipay-code",
  );

  await assert.rejects(
    wechatLoginCode({
      /** 开始平台登录 */
      login() {
        throw new Error("code=secret");
      },
    }),
    (error) => error instanceof SdkError && error.is(ErrPlatformLoginFailed),
  );
  await assert.rejects(
    alipayLoginCode({
      /** 返回认证码 */
      getAuthCode(options) {
        options.fail({ errorMessage: "secret" });
      },
    }),
    (error) => error instanceof SdkError && error.is(ErrPlatformLoginFailed),
  );

  for (const code of [undefined, "", "with space", "x".repeat(2049)])
    await assert.rejects(
      wechatLoginCode({
        /** 开始平台登录 */
        login(options) {
          options.success({ code });
        },
      }),
      failsWith(ErrPlatformCodeInvalid),
    );
});

test("random and login callbacks have bounded lifetime and immutable random output", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const noRandom = wechatRandomBytes({
    /** 返回随机值 */
    getRandomValues() {},
  })(32);
  const noLogin = alipayLoginCode({
    /** 返回认证码 */
    getAuthCode() {},
  });
  const checked = Promise.all([
    assert.rejects(
      noRandom,
      (error) => error instanceof SdkError && error.is(ErrSecureRandomTimeout),
    ),
    assert.rejects(
      noLogin,
      (error) => error instanceof SdkError && error.is(ErrPlatformLoginTimeout),
    ),
  ]);

  t.mock.timers.tick(10000);
  await checked;
  await assert.rejects(
    wechatRandomBytes({
      /** 返回随机值 */
      getRandomValues() {
        throw new Error("secret");
      },
    })(32),
    (error) => error instanceof SdkError && error.is(ErrSecureRandomFailed),
  );
  const data = new ArrayBuffer(32);
  const random = await wechatRandomBytes({
    /** 返回随机值 */
    getRandomValues(options) {
      options.success({ randomValues: data });
    },
  })(32);
  new Uint8Array(data).fill(255);

  assert.deepEqual(random, new Uint8Array(32));
});

test("CommonJS native factory is exported and checks its runtime before use", () => {
  const require = createRequire(import.meta.url);
  const mini = require("../dist/cjs/mini.js");
  assert.equal(typeof mini.wechatClient, "function");
  const api = {
    ...bridge().api,
    /** 提供测试随机源 */
    getRandomValues() {},
  };
  assert.ok(
    wechatClient(
      {
        issuer,
        clientID: "client",
        redirectURI: "https://app.test/callback",
      },
      api,
    ),
  );
});

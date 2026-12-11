import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CeruniteAPI,
  ApiError,
  ErrApiInput,
  ErrApiRejected,
  ErrApiNetwork,
  ErrApiCancelled,
  ErrApiTimeout,
  ErrApiResponse,
  ErrRequestTooLarge,
  ErrResponseEncodingInvalid,
  ErrResponseTooLarge,
  apiOperations,
  apiOperationAudience,
} from "../dist/api.js";

/** 创建 API 响应封装 */
function response(data, status = 200, code = 200) {
  return new Response(JSON.stringify({ code, msg: "operation denied", data }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("successful envelopes accept the HTTP status and the legacy success code", async () => {
  for (const code of [201, 200, 202]) {
    const data = { token: "fixture" };
    const api = new CeruniteAPI({
      baseURL: "https://id.example.test",
      /** 返回已创建且处于选定状态的信封代码 */
      fetch: async () => response(data, 201, code),
    });
    const request = api.request("/account/personal-tokens", { method: "POST" });
    if (code === 202) await assert.rejects(request, (e) => e.is(ErrApiRejected));
    else assert.deepEqual(await request, data);
  }
});

test("unknown operation names share the input failure before transport", async () => {
  const api = new CeruniteAPI({
    baseURL: "https://id.example.test",
    /** 如果未注册的操作发送请求，则会导致失败 */
    fetch: async () => assert.fail("unknown operation reached transport"),
  });
  for (const name of ["missingOperation", "toString", "constructor"]) {
    await assert.rejects(
      api.call(name),
      (error) => error instanceof ApiError && error.is(ErrApiInput),
    );
    assert.throws(
      () => apiOperationAudience(name),
      (error) => error instanceof ApiError && error.is(ErrApiInput),
    );
  }
});

test("invalid request methods are rejected before transport", async () => {
  const api = new CeruniteAPI({
    baseURL: "https://id.example.test",
    /** 如果传输层遇到无效的方法，则会导致失败 */
    fetch: async () => assert.fail("invalid method reached transport"),
  });
  for (const method of ["CONNECT", "trace", "TRACK", "GET ", "", "GET\n", 42, null])
    await assert.rejects(api.request("/auth/session", { method }), (e) => e.is(ErrApiInput));
});

test("account and administration sessions use isolated CSRF tokens", async () => {
  const requests = [];
  let account = "a1";
  let admin = "b1";
  const api = new CeruniteAPI({
    baseURL: "https://id.example.test",
    /** 提供所选受众的 CSRF 令牌 */
    csrfToken: (scope) => (scope === "admin" ? admin : account),
    /** 提供首选的响应语言 */
    language: () => "en-GB",
    /** 记录每个请求和响应，结果是一个空列表 */
    fetch: async (...args) => {
      requests.push(args);
      return response([]);
    },
  });
  await api.call("getAdminClients");
  account = "a2";
  admin = "b2";
  await api.call("getAuthSession");
  assert.equal(requests[0][1].headers["X-CSRF-Token"], "b1");

  assert.equal(requests[1][1].headers["X-CSRF-Token"], "a2");
  assert.equal(requests[0][1].credentials, "include");
  assert.equal(requests[0][1].redirect, "error");

  assert.equal(requests[0][1].headers["Accept-Language"], "en-GB");
});

test("registered operations encode parameters and query values without URL injection", async () => {
  let target;
  const api = new CeruniteAPI({
    baseURL: "https://id.example.test",
    /** 拦截测试客户端的请求并直接返回测试响应 */
    fetch: async (url) => {
      target = url;
      return response({});
    },
  });
  await api.call("getAdminUsersByUid", {
    params: { uid: "user?admin=1" },
    query: { page: 2, q: "some value" },
  });
  assert.equal(
    target,
    "https://id.example.test/api/v1/admin/users/user%3Fadmin%3D1?page=2&q=some+value",
  );

  await assert.rejects(api.call("getAdminUsersByUid", { params: { uid: "../keys" } }), (e) =>
    e.is(ErrApiInput),
  );

  assert.ok(Object.keys(apiOperations).length > 100);
});

test("unsafe origins and traversal never receive a request", async () => {
  for (const baseURL of [
    "http://remote.test",
    "https://u:p@id.test",
    "https://id.test/other",
    "https://id.test/?token=1",
  ])
    assert.throws(
      () => new CeruniteAPI({ baseURL }),
      (e) => e.is(ErrApiInput),
    );
  const api = new CeruniteAPI({
    baseURL: "http://localhost:8080",
    allowLocalHTTP: true,
    /** 拦截测试客户端的请求并直接返回测试响应 */
    fetch: () => {
      throw Error("must not send");
    },
  });

  for (const path of [
    "//evil.test",
    "/../keys",
    "/%2e%2e/keys",
    "/x\\evil",
    "/x#fragment",
    "/x%2fy",
  ])
    await assert.rejects(api.request(path), (e) => e.is(ErrApiInput));
});

test("metadata client identifiers stay within application revocation parameters", async () => {
  const id = "https://client.example/oauth/metadata?version=1&key=a%2Fb";
  const requests = [];
  const api = new CeruniteAPI({
    baseURL: "https://id.example.test",
    /** 拦截测试客户端的请求并直接返回测试响应 */
    fetch: async (url, options) => {
      requests.push([url, options.method]);
      return response({ ok: true });
    },
  });
  await api.call("deleteAccountAppsById", { params: { id } });
  await api.request(`/account/apps/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  await api.call("deleteAdminUsersByUidAppsById", {
    params: { uid: "user", id },
  });

  assert.deepEqual(requests, [
    [`https://id.example.test/api/v1/account/apps/${encodeURIComponent(id)}`, "DELETE"],
    [`https://id.example.test/api/v1/account/apps/${encodeURIComponent(id)}`, "DELETE"],
    [`https://id.example.test/api/v1/admin/users/user/apps/${encodeURIComponent(id)}`, "DELETE"],
  ]);

  for (const path of [
    `/account/sessions/${encodeURIComponent(id)}`,
    `/admin/users/${encodeURIComponent(id)}/apps/client`,
    `/account/apps/${encodeURIComponent("https://user:password@client.example/metadata")}`,
    `/account/apps/${encodeURIComponent("http://client.example/metadata")}`,
    `/account/apps/${encodeURIComponent("https://client.example/metadata#fragment")}`,
    `/account/apps/${encodeURIComponent(encodeURIComponent(id))}`,
    "/account/apps/%2e%2e",
  ])
    await assert.rejects(api.request(path, { method: "DELETE" }), (e) => e.is(ErrApiInput));
  await assert.rejects(api.request(`/account/apps/${encodeURIComponent(id)}`), (e) =>
    e.is(ErrApiInput),
  );
  assert.equal(requests.length, 3);
});

test("binary avatar uploads preserve bytes and do not become JSON", async () => {
  const avatar = new Blob(["avatar"]);
  const api = new CeruniteAPI({
    baseURL: "https://id.test",
    /** 拦截测试客户端的请求并直接返回测试响应 */
    fetch: async (_, options) => {
      assert.equal(options.body, avatar);
      assert.equal(options.headers["Content-Type"], "application/octet-stream");
      return response({});
    },
  });
  await api.request("/account/avatar", { method: "POST", body: avatar });
});

test("audit export returns a blob through the same transport", async () => {
  const api = new CeruniteAPI({
    baseURL: "https://id.test",
    /** 拦截测试客户端的请求并直接返回测试响应 */
    fetch: async (_, options) => {
      assert.equal(options.headers.Accept, "text/csv");
      return new Response("event\nlogin", {
        headers: { "Content-Type": "text/csv" },
      });
    },
  });
  assert.equal(await (await api.call("getAdminAuditExport")).text(), "event\nlogin");
});

test("stable failures retain their cause and bounded context without response bodies", async () => {
  const api = new CeruniteAPI({
    baseURL: "https://id.test",
    /** 拦截测试客户端的请求并直接返回测试响应 */
    fetch: async () => response({ secret: "never retain" }, 403, 403),
  });
  await assert.rejects(api.request("/admin/users"), (error) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.cause, ErrApiRejected);
    assert.equal(error.status, 403);
    assert.equal(error.code, 403);
    const enriched = error.withContext({ status: 409 });
    assert.equal(enriched.cause, error);
    assert.ok(enriched.is(ErrApiRejected));
    assert.equal(enriched.message, "api request rejected");
    assert.equal(JSON.stringify(error).includes("never retain"), false);
    return true;
  });
});

test("malformed envelopes and upstream network failures have separate categories", async () => {
  const bad = new CeruniteAPI({
    baseURL: "https://id.test",
    /** 拦截测试客户端的请求并直接返回测试响应 */
    fetch: async () => new Response('{"code":200}'),
  });
  await assert.rejects(bad.request("/auth/session"), (e) => e.is(ErrApiResponse));
  const offline = new CeruniteAPI({
    baseURL: "https://id.test",
    /** 拦截测试客户端的请求并直接返回测试响应 */
    fetch: async () => {
      throw Error("secret network URL");
    },
  });
  await assert.rejects(
    offline.request("/auth/session"),
    (e) => e.is(ErrApiNetwork) && !JSON.stringify(e).includes("secret"),
  );
});

test("JSON and download reads classify an interrupted response body alike", async () => {
  const cause = new TypeError("response stream interrupted");
  const api = new CeruniteAPI({
    baseURL: "https://id.test",
    /** 返回响应头以及响应体失败前的部分数据 */
    fetch: async () => {
      let started = false;
      return new Response(
        new ReadableStream({
          /** 在报告读取中断之前，先传递一个数据块 */
          pull(stream) {
            if (started) stream.error(cause);
            else {
              started = true;
              stream.enqueue(new Uint8Array([65]));
            }
          },
        }),
      );
    },
  });

  for (const operation of ["getAuthSession", "getAdminAuditExport"])
    await assert.rejects(
      api.call(operation),
      (error) =>
        error.is(ErrApiResponse) &&
        !error.is(ErrApiNetwork) &&
        error.status === 200 &&
        error.cause === cause,
    );
});

test("invalid CSRF header values fail before transport", async () => {
  for (const token of [42, "line\r\nbreak", "nul\0byte", "字"]) {
    const api = new CeruniteAPI({
      baseURL: "https://id.test",
      /** 提供无效的测试值 */
      csrfToken: () => token,
      /** 当客户端发送请求时，测试会失败 */
      fetch: async () => assert.fail("invalid CSRF header reached transport"),
    });
    await assert.rejects(api.call("getAuthSession"), (error) => error.is(ErrApiInput));
  }
});

test("the browser API accepts the success envelope for a created credential", async () => {
  const issued = { token: "sample-token", credential: { id: "sample-id" } };
  const api = new CeruniteAPI({
    baseURL: "https://id.test",
    /** 使用浏览器 API 成功时，返回创建状态 */
    fetch: async () => response(issued, 201, 200),
  });
  assert.deepEqual(
    await api.call("postAccountPersonalTokens", {
      body: { name: "Sample", expires_in_days: 1 },
    }),
    issued,
  );
});

test("registered credential operations reject incomplete deliveries and retain the response status", async () => {
  for (const [operation, data, valid] of [
    ["postAccountPersonalTokens", null, false],
    ["postAccountPersonalTokens", {}, false],
    ["postAccountPersonalTokens", { credential: { id: "entry" } }, false],
    ["postAccountPersonalTokens", { token: "issued", credential: {} }, false],
    ["postAdminClients", { kind: "public" }, false],
    ["postAdminClients", { client_id: "app", kind: "public" }, true],
    ["postAdminClients", { client_id: "app", kind: "confidential" }, false],
    ["postAdminClients", { client_id: "app", kind: "confidential", client_secret: "issued" }, true],
    ["postAccountRecoveryCodes", { recovery_codes: [] }, false],
    ["postAccountRecoveryCodes", { recovery_codes: ["first", " "] }, false],
    ["postAccountRecoveryCodes", { recovery_codes: ["first", "second"] }, true],
  ]) {
    const api = new CeruniteAPI({
      baseURL: "https://id.test",
      /** 返回选定的凭据投递方式 */
      fetch: async () => response(data, 201),
    });

    const reply = api.call(operation, { body: {} });
    if (valid) assert.deepEqual(await reply, data);
    else await assert.rejects(reply, (error) => error.is(ErrApiResponse) && error.status === 201);
  }
});

test("cancellation and deadlines retain distinct causes and never retry mutations", async () => {
  let count = 0;
  const api = new CeruniteAPI({
    baseURL: "https://id.test",
    timeoutMs: 10,
    /** 拦截测试客户端的请求并直接返回测试响应 */
    fetch: async (_, options) => {
      count++;
      return new Promise((resolve, reject) =>
        options.signal.addEventListener("abort", () => reject(Error("aborted"))),
      );
    },
  });

  await assert.rejects(api.request("/auth/login", { method: "POST", body: {} }), (e) =>
    e.is(ErrApiTimeout),
  );
  assert.equal(count, 1);
  const controller = new AbortController();
  const reason = new Error("caller stopped the request");
  const sending = api.request("/auth/session", { signal: controller.signal });
  controller.abort(reason);
  await assert.rejects(sending, (e) => e.is(ErrApiCancelled) && e.cause === reason);
  assert.equal(count, 2);

  await assert.rejects(
    api.request("/auth/session", { signal: controller.signal }),
    (e) => e.is(ErrApiCancelled) && e.cause === reason,
  );
  assert.equal(count, 2);
});

test("a decoded rejection retains its recovery fields when cancellation arrives with the body", async () => {
  const controller = new AbortController();
  const api = new CeruniteAPI({
    baseURL: "https://id.test",
    /** 在元数据提取过程中，如果服务器拒绝服务或出现其他问题，将取消提取操作 */
    fetch: async () => {
      const response = new Response(
        JSON.stringify({
          code: 401,
          data: null,
          error_code: "authentication_required",
          error_key: "authentication_required",
        }),
        { status: 401, headers: { "Retry-After": "7" } },
      );

      const read = response.headers.get.bind(response.headers);
      response.headers.get = (key) => {
        controller.abort();
        return read(key);
      };
      return response;
    },
  });
  await assert.rejects(
    api.call("getAuthSession", { signal: controller.signal }),
    (error) =>
      error.is(ErrApiRejected) &&
      error.status === 401 &&
      error.code === 401 &&
      error.errorKey === "authentication_required" &&
      error.retryAfter === 7,
  );
});

test("a body deadline preserves the status and retry hint from the headers", async () => {
  const api = new CeruniteAPI({
    baseURL: "https://id.test",
    timeoutMs: 5,
    /** 在主体不可用时提供响应头信息 */
    fetch: async () =>
      new Response(new ReadableStream(), {
        status: 429,
        headers: { "Retry-After": "9" },
      }),
  });
  await assert.rejects(
    api.call("getAuthSession"),
    (error) =>
      error.is(ErrApiTimeout) &&
      error.status === 429 &&
      error.retryAfter === 9 &&
      error.cause.name === "TimeoutError",
  );
});

test("an unreadable rate limit response retains its retry hint and decoding category", async () => {
  const broken = new ReadableStream({
    /** 报告中断的响应体 */
    start(controller) {
      controller.error(new Error("read interrupted"));
    },
  });

  for (const [body, fault] of [
    ["temporarily busy", ErrApiResponse],
    [new Uint8Array([0xff]), ErrResponseEncodingInvalid],
    [broken, ErrApiResponse],
  ]) {
    const api = new CeruniteAPI({
      baseURL: "https://id.test",
      /** 返回限流标头，与不可读取的正文无关 */
      fetch: async () => new Response(body, { status: 429, headers: { "Retry-After": "37" } }),
    });
    await assert.rejects(
      api.call("getAuthSession"),
      (error) =>
        error instanceof ApiError &&
        error.is(fault) &&
        error.status === 429 &&
        error.retryAfter === 37,
    );
  }
});

test("malformed UTF-8 in an otherwise valid API envelope retains its own category", async () => {
  const bytes = new TextEncoder().encode('{"code":200,"data":"x"}');
  bytes[bytes.indexOf(120)] = 0xff;
  const api = new CeruniteAPI({
    baseURL: "https://id.test",
    /** 在响应字符串中返回损坏的字节 */
    fetch: async () => new Response(bytes),
  });
  await assert.rejects(
    api.call("getAuthSession"),
    (error) =>
      error instanceof ApiError &&
      error.is(ErrResponseEncodingInvalid) &&
      error.status === 200 &&
      error.context.resourceID === "getAuthSession" &&
      error.cause instanceof TypeError,
  );
});

test("body limits count UTF-8 bytes and preserve the avatar upload allowance", async () => {
  let sent = 0;
  const api = new CeruniteAPI({
    baseURL: "https://id.test",
    /** 统计通过本地验证的请求数量 */
    fetch: async () => {
      sent++;
      return response(true);
    },
  });
  const limit = 64 * 1024;
  const avatar = 5 * 1024 * 1024;

  const full = "😀".repeat(limit / 4 - 1) + "ab";
  await api.request("/account/profile", { method: "PATCH", body: full });
  await assert.rejects(
    api.request("/account/profile", { method: "PATCH", body: full + "字" }),
    (error) => error.is(ErrRequestTooLarge),
  );

  await api.call("postAccountAvatar", {
    body: new Blob([new Uint8Array(avatar)]),
  });
  await assert.rejects(
    api.call("postAccountAvatar", {
      body: new Blob([new Uint8Array(avatar + 1)]),
    }),
    (error) => error.is(ErrRequestTooLarge),
  );
  await assert.rejects(
    api.request("/other", {
      method: "POST",
      body: new Blob([new Uint8Array(limit + 1)]),
    }),
    (error) => error.is(ErrRequestTooLarge),
  );
  assert.equal(sent, 2);
});

test("only template management operations can send and read large email designs", async () => {
  const html = "<p>{{code}}</p>" + "A".repeat(1100 * 1024);
  const data = { code_mail_templates: { en: { subject: "Code", html } } };
  let sent = 0;
  const api = new CeruniteAPI({
    baseURL: "https://id.test",
    /** 原样返回模板，覆盖保存时的响应和再次读取的响应 */
    fetch: async (_url, options) => {
      sent++;
      if (options.body) assert.deepEqual(JSON.parse(options.body), data);
      return response(data);
    },
  });

  // 只有能够返回完整邮件模板的操作才使用管理额度
  for (const [method, route] of [
    ["PATCH", "/admin/settings"],
    ["GET", "/admin/settings"],
    ["POST", "/admin/clients"],
    ["PATCH", "/admin/clients/test"],
    ["GET", "/admin/clients/test"],
  ]) {
    assert.deepEqual(
      await api.request(route, { method, ...(method !== "GET" && { body: data }) }),
      data,
    );
  }

  for (const [method, path, body] of [
    ["PATCH", "/account/profile", data],
    ["POST", "/admin/settings", data],
    ["PATCH", "/admin/clients/test/branding", data],
    ["PATCH", "/admin/settings", "字".repeat(Math.ceil((4 * 1024 * 1024) / 3))],
  ]) {
    await assert.rejects(api.request(path, { method, body }), (error) =>
      error.is(ErrRequestTooLarge),
    );
  }
  assert.equal(sent, 5);
  await assert.rejects(api.request("/admin/clients"), (error) => error.is(ErrResponseTooLarge));
});

test("HTML escaping on the server does not prevent reopening an accepted template", async () => {
  const count = 1536 * 1024;
  const api = new CeruniteAPI({
    baseURL: "https://id.test",
    /** 模拟 Go 将 HTML 中的与号逐个转义后的管理响应 */
    fetch: async () =>
      new Response('{"code":200,"data":{"html":"' + "\\u0026".repeat(count) + '"}}'),
  });
  const result = await api.request("/admin/settings");
  assert.equal(result.html, "&".repeat(count));
});

test("cancellation retains an overflow that has already failed response decoding", async () => {
  const controller = new AbortController();
  const api = new CeruniteAPI({
    baseURL: "https://id.test",
    /** 在释放过大的响应体时取消调用者 */
    fetch: async () =>
      new Response(
        new ReadableStream({
          /** 提供超出读取器容量的数据块 */
          start(stream) {
            stream.enqueue(new Uint8Array(1024 * 1024 + 1));
          },
          /** 在读取器释放流时提供取消操作 */
          cancel() {
            controller.abort();
          },
        }),
      ),
  });

  await assert.rejects(
    api.call("getAuthSession", { signal: controller.signal }),
    (error) =>
      error.is(ErrApiCancelled) && error.is(ErrResponseTooLarge) && error.cause.is(ErrApiResponse),
  );
});

test("JSON responses are bounded across chunks and oversized streams are cancelled", async () => {
  const limit = 1024 * 1024;
  const payload = new TextEncoder().encode('{"code":200,"data":true}');
  const padding = new Uint8Array(limit - payload.length).fill(32);
  const complete = new Response(
    new ReadableStream({
      /** 写入恰好 1 MiB 的 JSON 数据 */
      start(controller) {
        controller.enqueue(payload);
        controller.enqueue(padding);
        controller.close();
      },
    }),
  );

  let cancelled = false;
  const oversized = new Response(
    new ReadableStream({
      /** 发送一个额外的字节，但不结束响应 */
      start(controller) {
        controller.enqueue(payload);
        controller.enqueue(padding);
        controller.enqueue(Uint8Array.of(32));
      },
      /** 记录超大身体的释放 */
      cancel() {
        cancelled = true;
      },
    }),
  );

  const responses = [complete, oversized];
  const api = new CeruniteAPI({
    baseURL: "https://id.test",
    /** 提供下一个 JSON 数据流 */
    fetch: async () => responses.shift(),
  });
  assert.equal(await api.request("/auth/session"), true);
  await assert.rejects(
    api.request("/auth/session"),
    (e) => e.is(ErrApiResponse) && e.status === 200,
  );
  assert.equal(cancelled, true);
});

test("downloads allow larger bodies than JSON and still have a limit", async () => {
  const responses = [
    new Response(new Uint8Array(2 * 1024 * 1024), {
      headers: { "Content-Type": "text/csv" },
    }),
    new Response(
      new ReadableStream({
        /** 提供超出允许大小的额外一个字节下载数据 */
        start(controller) {
          controller.enqueue(new Uint8Array(64 * 1024 * 1024 + 1));
          controller.close();
        },
      }),
    ),
  ];

  const api = new CeruniteAPI({
    baseURL: "https://id.test",
    /** 提供下一个下载流 */
    fetch: async () => responses.shift(),
  });
  const download = await api.call("getAdminAuditExport");
  assert.equal(download.size, 2 * 1024 * 1024);
  assert.equal(download.type, "text/csv");
  await assert.rejects(
    api.download("/admin/audit/export"),
    (e) => e.is(ErrApiResponse) && e.status === 200,
  );
});

test("invalid query values and a body on GET fail before transport", async () => {
  let requests = 0;
  const api = new CeruniteAPI({
    baseURL: "https://id.test",
    /** 统计到达传输层的请求数量 */
    fetch: async () => {
      requests++;
      return response({});
    },
  });
  for (const query of [null, [], { page: null }, { page: [1, 2] }, { page: Infinity }]) {
    await assert.rejects(api.call("getAdminUsers", { query }), (error) => error.is(ErrApiInput));
  }

  await assert.rejects(api.request("/auth/session?name=two words"), (error) =>
    error.is(ErrApiInput),
  );
  await assert.rejects(api.request("/auth/session", { body: {} }), (error) =>
    error.is(ErrApiInput),
  );
  await assert.rejects(api.call("getAuthSession", { timeoutMs: 120001 }), (error) =>
    error.is(ErrApiInput),
  );
  assert.equal(requests, 0);
});

test("administrator elevation uses account proof while administrator sessions use their own proof", async () => {
  const sent = [];
  const api = new CeruniteAPI({
    baseURL: "https://id.test",
    /** 提供所选受众的 CSRF 令牌 */
    csrfToken: (audience) => audience,
    /** 拦截测试客户端的请求并直接返回测试响应 */
    fetch: async (_, options) => {
      sent.push(options.headers["X-CSRF-Token"]);
      return response({});
    },
  });
  await api.call("getAdminAuthSession");
  await api.call("postAdminAuthElevate");
  await api.call("postAdminAuthTotp", { body: { code: "123456" } });
  await api.call("postAdminAuthReauth", { body: { password: "a password" } });
  assert.deepEqual(sent, ["admin", "account", "account", "admin"]);
});

test("public bootstrap sends neither session credentials nor a CSRF token", async () => {
  const api = new CeruniteAPI({
    baseURL: "https://id.test",
    /** 提供所选受众的 CSRF 令牌 */
    csrfToken: () => "private-csrf",
    /** 拦截测试客户端的请求并直接返回测试响应 */
    fetch: async (_, options) => {
      assert.equal(options.credentials, "omit");
      assert.equal(options.headers["X-CSRF-Token"], undefined);
      return response({});
    },
  });
  await api.request("/public/config", { credentials: "omit" });
});

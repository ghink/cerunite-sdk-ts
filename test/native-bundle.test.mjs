import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createContext, runInContext } from "node:vm";
import { generateKeyPairSync, randomBytes, sign, createHash } from "node:crypto";

const source = await readFile(new URL("../dist/native/index.js", import.meta.url), "utf8");
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = {
  ...keys.publicKey.export({ format: "jwk" }),
  kid: "native",
  alg: "RS256",
  use: "sig",
};
/** 在不考虑平台或网络 API 的情况下，将单文件包加载到上下文中 */
function nativeSDK() {
  const context = createContext({
    module: { exports: {} },
    setTimeout,
    clearTimeout,
    ArrayBuffer,
    Uint8Array,
  });

  // 仅暴露小程序运行时所传递的桥梁
  runInContext("exports = module.exports; Object.hasOwn = undefined", context);
  runInContext(source, context, { timeout: 5000 });
  assert.equal(runInContext("typeof URL", context), "undefined");
  assert.equal(runInContext("typeof URLSearchParams", context), "undefined");
  assert.equal(runInContext("typeof Buffer", context), "undefined");
  return context.module.exports;
}

/** 使用测试数据密钥对 ID 令牌进行签名 */
function signed(claims) {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", kid: "native" })).toString("base64url");
  const input = header + "." + Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = sign("RSA-SHA256", Buffer.from(input), keys.privateKey);
  return input + "." + signature.toString("base64url");
}

/** 计算凭证的 S256 质询 */
function challenge(verifier) {
  return createHash("sha256").update(verifier).digest("base64url");
}

/** 为测试数据提供签发方元数据 */
function metadata(issuer) {
  return {
    issuer,
    authorization_endpoint: issuer + "/authorize",
    token_endpoint: issuer + "/token",
    jwks_uri: issuer + "/keys",
    userinfo_endpoint: issuer + "/userinfo",
    revocation_endpoint: issuer + "/revoke",
    end_session_endpoint: issuer + "/logout",
  };
}

/** 回应支持访问端点并记录撤销信息 */
function supportResponse(state, request) {
  switch (new URL(request.url).pathname) {
    case "/.well-known/openid-configuration":
      return metadata(state.issuer);
    case "/token": {
      const form = new URLSearchParams(request.body);
      assert.equal(challenge(form.get("code_verifier")), state.flow.codeChallenge);
      return {
        access_token: "native-support-secret",
        token_type: "Bearer",
        issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
        expires_in: 60,
        scope: "openid",
      };
    }

    case "/userinfo":
      assert.equal(request.headers["Authorization"], "Bearer native-support-secret");
      return { sub: "target", act: { sub: "actor" } };
    case "/revoke":
      state.revoked = true;
      return undefined;
    default:
      return assert.fail("unexpected native request");
  }
}

test("native impersonation uses S256 and mandatory actor without DOM or modern Object.hasOwn", async () => {
  const sdk = nativeSDK();
  const state = {
    issuer: "https://id.example.test",
    flow: undefined,
    revoked: false,
  };
  const client = new sdk.Client({
    issuer: state.issuer,
    clientID: "support-native",
    redirectURI: "https://app.example.test/callback",
    crypto: sdk.miniCryptoAdapter(async (n) => new Uint8Array(randomBytes(n))),
    /** 响应签发方提供的每个支持请求 */
    transport: async (request) => {
      const data = supportResponse(state, request);
      return { status: 200, body: data ? JSON.stringify(data) : "" };
    },
  });

  state.flow = await client.beginImpersonation({
    subject: "target",
    actor: "actor",
  });
  const session = await client.completeImpersonation(state.flow.state, "A".repeat(43));
  assert.equal(session.info.actor, "actor");
  await session.close();
  assert.equal(state.revoked, true);
});

/** 使用与原生事务绑定的 ID 令牌响应令牌端点 */
function nativeTokens(state, options) {
  const form = new URLSearchParams(options.data);
  assert.equal(form.get("code"), "one-use-code");
  assert.equal(form.get("client_secret"), null);
  const now = Math.floor(Date.now() / 1000);
  const hash = createHash("sha256").update("access").digest().subarray(0, 16);

  return {
    token_type: "Bearer",
    access_token: "access",
    expires_in: 600,
    id_token: signed({
      iss: state.issuer,
      sub: "uid-verified",
      aud: "client",
      nonce: state.transaction.nonce,
      exp: now + 600,
      iat: now,
      at_hash: hash.toString("base64url"),
    }),
  };
}

/** 响应原生登录端点和它们所指向的签发方端点 */
function nativeResponse(state, options) {
  switch (new URL(options.url).pathname) {
    case "/native/v1/login":
      state.transaction = JSON.parse(options.data);
      assert.equal(state.transaction.platform_code, "fresh-platform-code");
      assert.equal(state.transaction.code_verifier, undefined);
      return {
        status: "pending",
        request_handle: "H".repeat(43),
        expires_in: 600,
      };
    case "/native/v1/result": {
      const proof = JSON.parse(options.data);

      assert.equal(challenge(proof.code_verifier), state.transaction.code_challenge);
      return {
        status: "complete",
        code: "one-use-code",
        expires_in: 60,
        state: state.transaction.state,
        redirect_uri: state.transaction.redirect_uri,
      };
    }

    case "/.well-known/openid-configuration":
      return metadata(state.issuer);
    case "/token":
      return nativeTokens(state, options);
    case "/keys":
      return { keys: [jwk] };
    default:
      return assert.fail("unexpected SDK endpoint");
  }
}

/** 创建从测试数据签发方返回的微信桥接 */
function nativeBridges(state) {
  return {
    /** 报告支持的基库版本 */
    getAppBaseInfo: () => ({ SDKVersion: "3.2.2" }),
    /** 报告支持的设备平台 */
    getDeviceInfo: () => ({ platform: "android" }),
    /** 提供加密随机值 */
    getRandomValues(options) {
      const value = randomBytes(options.length);
      const end = value.byteOffset + value.byteLength;
      options.success({
        randomValues: value.buffer.slice(value.byteOffset, end),
      });
    },

    /** 异步响应本地请求，就像平台回调一样 */
    request(options) {
      state.requests++;
      assert.equal(options.redirect, "manual");
      Promise.resolve()
        .then(() => {
          const response = JSON.stringify(nativeResponse(state, options));
          const data = new TextEncoder().encode(response).buffer;
          options.success({ statusCode: 200, header: {}, data });
        })
        .catch(options.fail);
      return {
        /** 取消待处理的平台请求 */
        abort() {},
        /** 接受重定向标头观察器 */
        onHeadersReceived() {},
      };
    },
  };
}

test("standalone native bundle verifies mini PKCE flow without browser globals or require", async () => {
  const sdk = nativeSDK();
  const state = {
    issuer: "https://passport.example.test",
    transaction: undefined,
    requests: 0,
  };
  const client = sdk.wechatClient(
    {
      issuer: state.issuer,
      clientID: "client",
      redirectURI: "https://business.example.test/callback",
    },
    nativeBridges(state),
  );

  const flow = await client.beginMiniLogin("connection", "fresh-platform-code");
  assert.equal(flow.interactionURI, undefined);
  const result = await client.pollMiniLogin(flow.transactionID);
  assert.equal(result.status, "complete");
  assert.equal(result.tokens.claims.sub, "uid-verified");
  await assert.rejects(
    client.pollMiniLogin(flow.transactionID),
    (error) => error instanceof sdk.SdkError && error.is(sdk.ErrTransactionMissing),
  );
  assert.equal(state.requests, 5);
});

test("native entry has no hosted-page navigation helper", () => {
  const sdk = nativeSDK();
  assert.equal(sdk.miniInteractionPage, undefined);
  assert.equal(typeof sdk.Client.prototype.miniInteraction, "function");
});

import { test } from "node:test";
import assert from "node:assert/strict";

const whitespace = [
  " ",
  "\t",
  "\n",
  "\r",
  "\v",
  "\f",
  "\u00a0",
  "\u2003",
  "\u2028",
  "\u2029",
  "\ufeff",
];
const controls = ["\0", "\x01", "\x1f", "\x7f"];

/** 创建一个独立的浏览器 API，并记录所有传输的 URL */
function pathFixture(sdk) {
  const calls = [];
  const api = new sdk.CeruniteAPI({
    baseURL: "https://issuer.example.test",
    /** 记录传输的 URL，并返回成功的 API 结果 */
    fetch: async (url) => {
      calls.push(url);
      return new Response(JSON.stringify({ code: 200, data: {} }), {
        status: 200,
      });
    },
  });
  return { api, calls };
}

for (const entry of ["../dist/api.js", "../dist/cjs/api.js"]) {
  const imported = await import(entry);
  const sdk = imported.default ?? imported;
  test(`raw and encoded path whitespace is rejected before transport by ${entry}`, async () => {
    const { api, calls } = pathFixture(sdk);
    for (const value of [...whitespace, ...controls]) {
      for (const character of [value, encodeURIComponent(value)]) {
        for (const path of [
          `/account/pro${character}file`,
          `/account/profile${character}`,
          `${character}/account/profile`,
        ]) {
          await assert.rejects(api.request(path), (error) => error.is(sdk.ErrApiInput));
          await assert.rejects(api.download(path), (error) => error.is(sdk.ErrApiInput));
        }
      }
    }

    for (const value of ["\t", "\n", "\r", "\v", "\f", ...controls]) {
      for (const character of [value, encodeURIComponent(value)]) {
        await assert.rejects(api.request(`/account/profile?q=a${character}b`), (error) =>
          error.is(sdk.ErrApiInput),
        );
      }
      await assert.rejects(api.call("getAdminUsers", { query: { q: value } }), (error) =>
        error.is(sdk.ErrApiInput),
      );
    }
    assert.deepEqual(calls, []);
  });

  test(`generated path parameters reject whitespace without a request through ${entry}`, async () => {
    const { api, calls } = pathFixture(sdk);
    for (const value of [...whitespace, ...controls]) {
      for (const uid of [value, `account${value}id`, `${value}account`, `account${value}`]) {
        await assert.rejects(api.call("getAdminUsersByUid", { params: { uid } }), (error) =>
          error.is(sdk.ErrApiInput),
        );
      }
    }
    assert.deepEqual(calls, []);
  });

  test(`unpaired surrogate path parameters retain their input error context through ${entry}`, async () => {
    const { api, calls } = pathFixture(sdk);
    for (const uid of [String.fromCharCode(0xd800), String.fromCharCode(0xdfff)]) {
      await assert.rejects(
        api.call("getAdminUsersByUid", { params: { uid } }),
        (error) =>
          error instanceof sdk.ApiError &&
          error.is(sdk.ErrApiInput) &&
          error.context.resourceID === "getAdminUsersByUid" &&
          error.cause instanceof URIError,
      );
    }
    assert.deepEqual(calls, []);
  });

  test(`query whitespace and encoded metadata client identifiers preserve their bytes through ${entry}`, async () => {
    const { api, calls } = pathFixture(sdk);
    const spaces = whitespace.filter((value) => value.charCodeAt(0) >= 32);
    for (const value of spaces) {
      const query = `before${value}after`;
      await api.call("getAdminUsers", { query: { q: query } });
      assert.equal(new URL(calls.at(-1)).searchParams.get("q"), query);
    }
    const identifier = "https://client.example/metadata%20file?label=hello%20world";
    await api.call("deleteAccountAppsById", { params: { id: identifier } });
    assert.equal(
      calls.at(-1),
      "https://issuer.example.test/api/v1/account/apps/" + encodeURIComponent(identifier),
    );
    assert.equal(calls.length, spaces.length + 1);
  });
}

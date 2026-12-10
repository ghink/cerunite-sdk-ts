import { test } from "node:test";
import assert from "node:assert/strict";
import * as sdk from "../dist/index.js";
import * as api from "../dist/api.js";
import * as native from "../dist/native/index.mjs";
import { fixture } from "./helpers/issuer.mjs";

/** 按名称列出条目中导出的失败类别 */
function sentinels(entry) {
  return Object.entries(entry).filter(
    ([name, value]) => name.startsWith("Err") && value instanceof Error,
  );
}

/** 从哨兵名称中提取稳定密钥 */
function derivedKey(name) {
  return name
    .slice(3)
    .match(/[A-Z]+(?=[A-Z][a-z])|[A-Z]?[a-z0-9]+|[A-Z]+/g)
    .join("_")
    .toLowerCase();
}

test("sentinel names lead with their subject and capitalise initialisms", () => {
  const names = sentinels(sdk).map(([name]) => name);
  assert.ok(names.length >= 70);
  for (const name of names) {
    assert.doesNotMatch(name, /^Err(Invalid|Unknown|Unsafe|Untrusted|Unverified)/);
    assert.doesNotMatch(name, /Url|Uri|Jwks|IdToken|Webcrypto/);
  }
});

test("every sentinel is frozen and keyed by its own name", () => {
  for (const [name, fault] of [...sentinels(sdk), ...sentinels(api)]) {
    assert.ok(Object.isFrozen(fault), name);
    assert.equal(fault.key, derivedKey(name), name);
  }
  const keys = sentinels(api).map(([, fault]) => fault.key);
  assert.equal(new Set(keys).size, keys.length);
});

test("the native bundle exports the same sentinels as the browser entry", () => {
  const expected = sentinels(sdk).map(([name, fault]) => name + ":" + fault.key);
  const actual = sentinels(native).map(([name, fault]) => name + ":" + fault.key);
  assert.deepEqual(actual.sort(), expected.sort());
});

test("one sentinel covers configured and received callback addresses", async () => {
  assert.equal(sdk.ErrInvalidCallback, undefined);
  const f = fixture();
  assert.throws(
    () => new sdk.Client({ ...f.config, redirectURI: f.config.redirectURI + "#x" }),
    (error) => error.is(sdk.ErrCallbackInvalid),
  );

  await f.begin();
  await assert.rejects(
    f.client.completeLogin(f.callback() + "&code=second"),
    (error) =>
      error.is(sdk.ErrCallbackInvalid) &&
      error.context.operation === "login.complete" &&
      error.context.resourceID === "code",
  );
});

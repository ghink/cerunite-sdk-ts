import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Client, ErrCallbackInvalid } from "../dist/index.js";
import { backendFile } from "../scripts/backend.mjs";
import { failsWith, fixture } from "./helpers/issuer.mjs";

test("registered callback queries match the issuer contract", (t) => {
  const source = backendFile("internal/handler/testdata/callback-queries.json");
  assert.ifError(source.problem);
  if (!source.path) return t.skip("issuer checkout unavailable");
  const config = fixture().config;
  for (const { query, valid } of JSON.parse(readFileSync(source.path, "utf8"))) {
    /** 使用契约提供的固定查询配置客户端 */
    const configure = () => new Client({ ...config, redirectURI: config.redirectURI + query });
    if (valid) assert.doesNotThrow(configure, query);
    else assert.throws(configure, failsWith(ErrCallbackInvalid), query);
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { CeruniteAPI } from "../dist/api.js";

test("application patches preserve omission and explicit false or empty lists", async () => {
  const api = new CeruniteAPI({
    baseURL: "https://id.example.test",
    /** 通过独立的 HTTP 响应转发传输的文档 */
    fetch: async (url, options) => {
      assert.equal(url, "https://id.example.test/api/v1/admin/clients/application");
      assert.equal(options.method, "PATCH");
      return new Response(JSON.stringify({ code: 200, data: JSON.parse(options.body) }), {
        headers: { "Content-Type": "application/json" },
      });
    },
  });

  for (const body of [
    {},
    { name: "Renamed" },
    { disabled: false, post_logout_redirect_uris: [] },
  ]) {
    assert.deepEqual(
      await api.call("patchAdminClientsById", {
        params: { id: "application" },
        body,
      }),
      body,
    );
  }
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const catalogue = JSON.parse(readFileSync(join(root, "api-routes.json"), "utf8"));

/** 以检查模式运行生成器并返回检查结果，调用方可以指定后端 */
function check(script, backend, ...options) {
  const env = { ...process.env, CERUNITE_CORE_ROOT: backend ?? "" };
  const result = spawnSync(
    process.execPath,
    [join(root, "scripts", script), "--check", ...options],
    {
      env,
      encoding: "utf8",
    },
  );
  return { status: result.status, output: result.stdout + result.stderr };
}

/** 为给定的浏览器路由创建后端发布的文件 */
function backend(routes) {
  const directory = mkdtempSync(join(tmpdir(), "cerunite-backend-"));
  mkdirSync(join(directory, "internal/handler/testdata"), { recursive: true });
  mkdirSync(join(directory, "contracts"));
  const manifest = [
    ...routes.map((route) => ({
      method: route.method,
      path: "/api/v1" + route.path,
      guards: route.audience === "admin" ? ["transport/browser.AdminAudience"] : [],
    })),
    { method: "GET", path: "/management/v1/users", guards: [] },
  ];
  writeFileSync(join(directory, "internal/handler/testdata/routes.json"), JSON.stringify(manifest));
  const codes = readFileSync(join(root, "api-error-codes.json"), "utf8");
  writeFileSync(join(directory, "contracts/error-codes.json"), codes);
  return directory;
}

test("a check without a named backend reports the comparison it skipped, and fails once the backend is required", () => {
  for (const script of ["api-catalogue.mjs", "api-error-codes.mjs"]) {
    const lenient = check(script);
    assert.equal(lenient.status, 0);
    assert.match(lenient.output, /^Skipped .*no backend source is named/);

    const strict = check(script, undefined, "--backend");
    assert.equal(strict.status, 1);
    assert.match(strict.output, /set CERUNITE_CORE_ROOT/);

    const absent = check(script, join(tmpdir(), "cerunite-no-such-backend"));
    assert.equal(absent.status, 1);
    assert.match(absent.output, /names no backend source/);
  }
});

test("the catalogue is compared with the routes the backend records, apart from other route families", () => {
  const routes = Object.values(catalogue);
  const matching = backend(routes);
  const lacking = backend(routes.slice(1));
  const moved = backend([{ ...routes[0], path: routes[0].path + "/moved" }, ...routes.slice(1)]);
  const changedAudience = backend([{ ...routes[0], audience: "admin" }, ...routes.slice(1)]);

  try {
    assert.deepEqual(check("api-catalogue.mjs", matching, "--backend"), {
      status: 0,
      output: "",
    });
    assert.deepEqual(check("api-error-codes.mjs", matching, "--backend"), {
      status: 0,
      output: "",
    });

    for (const directory of [lacking, moved, changedAudience]) {
      const result = check("api-catalogue.mjs", directory);
      assert.equal(result.status, 1);
      assert.match(result.output, /differs from registered routes/);
    }
  } finally {
    for (const directory of [matching, lacking, moved, changedAudience])
      rmSync(directory, { recursive: true });
  }
});

test("a published code list that differs from the repository copy fails the check", () => {
  const directory = backend(Object.values(catalogue));

  try {
    const codes = JSON.parse(readFileSync(join(directory, "contracts/error-codes.json"), "utf8"));
    writeFileSync(join(directory, "contracts/error-codes.json"), JSON.stringify(codes.slice(1)));
    const result = check("api-error-codes.mjs", directory);
    assert.equal(result.status, 1);
    assert.match(result.output, /differs from the published server list/);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

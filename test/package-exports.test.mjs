import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));
const require = createRequire(import.meta.url);

/** 编译消费者文件并返回其格式化的诊断信息 */
function diagnostics(file, options) {
  const path = fileURLToPath(new URL(file, import.meta.url));
  const program = ts.createProgram([path], {
    noEmit: true,
    strict: true,
    skipLibCheck: true,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
    types: [],
    ...options,
  });
  return ts.formatDiagnostics(ts.getPreEmitDiagnostics(program), {
    /** 保留文件名称原样 */
    getCanonicalFileName: (name) => name,
    /** 报告相对于工作目录的路径 */
    getCurrentDirectory: () => process.cwd(),
    /** 将诊断信息用换行符分隔 */
    getNewLine: () => "\n",
  });
}

test("every entry declares types and a module for both module formats", () => {
  assert.deepEqual(Object.keys(manifest.exports), [".", "./mini", "./native", "./api"]);
  for (const [entry, conditions] of Object.entries(manifest.exports)) {
    assert.deepEqual(Object.keys(conditions), ["import", "require"], entry);
    for (const [format, target] of Object.entries(conditions)) {
      assert.deepEqual(Object.keys(target), ["types", "default"], entry);
      for (const file of Object.values(target))
        assert.ok(existsSync(new URL(file, root)), `${entry} ${format} ${file}`);
    }
    assert.match(conditions.require.types, /^\.\/dist\/cjs\/.+\.d\.ts$/);
    assert.doesNotMatch(conditions.import.types, /\/cjs\//);
  }
});

test("a CommonJS consumer resolves CommonJS declarations for every entry", () => {
  for (const module of [ts.ModuleKind.Node16, ts.ModuleKind.NodeNext]) {
    const output = diagnostics("./types/commonjs.cts", {
      module,
      target: ts.ScriptTarget.ES2022,
    });
    assert.equal(output, "");
  }
});

test("each module format loads its own build of every entry", async () => {
  const formats = new Map();
  const entries = [
    ["@cerunite/sdk", "Client"],
    ["@cerunite/sdk/mini", "wechatClient"],
    ["@cerunite/sdk/native", "Client"],
  ];
  for (const [entry, name] of entries) {
    const required = require(entry),
      imported = await import(entry);
    assert.equal(typeof required[name], "function", entry);
    assert.equal(typeof imported[name], "function", entry);
    formats.set(entry, [require.resolve(entry), import.meta.resolve(entry)]);
  }

  assert.match(formats.get("@cerunite/sdk")[0], /dist\/cjs\/index\.js$/);
  assert.match(formats.get("@cerunite/sdk")[1], /dist\/index\.js$/);
  assert.match(formats.get("@cerunite/sdk/native")[0], /dist\/native\/index\.js$/);
  assert.match(formats.get("@cerunite/sdk/native")[1], /dist\/native\/index\.mjs$/);
  assert.equal(typeof require("@cerunite/sdk/api").CeruniteAPI, "function");
  assert.throws(() => require.resolve("@cerunite/sdk/internal/values.js"), {
    code: "ERR_PACKAGE_PATH_NOT_EXPORTED",
  });
});

test("only modules imported by the published builds are runtime dependencies", () => {
  assert.deepEqual(Object.keys(manifest.dependencies), ["jsrsasign"]);
  assert.ok(manifest.devDependencies["core-js-pure"]);
  const lock = JSON.parse(readFileSync(new URL("package-lock.json", root), "utf8"));
  assert.deepEqual(lock.packages[""].dependencies, manifest.dependencies);
  assert.equal(lock.packages["node_modules/core-js-pure"].dev, true);

  const native = readFileSync(new URL("dist/native/index.js", root), "utf8");
  assert.doesNotMatch(native, /require\(["']core-js-pure/);
  assert.equal(manifest.private, true);
});

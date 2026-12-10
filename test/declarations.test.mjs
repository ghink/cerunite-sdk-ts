import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/** 断言已安装的公共声明符合测试数据 */
function assertDeclarations(fixture, settings) {
  const source = fileURLToPath(new URL("./types/" + fixture, import.meta.url));
  const program = ts.createProgram([source], {
    noEmit: true,
    strict: true,
    module: ts.ModuleKind.NodeNext,
    ...settings,
  });
  assertDiagnostics(program);
}

/** 报告公共 API 类型错误及其来源位置 */
function assertDiagnostics(program) {
  const diagnostics = ts.getPreEmitDiagnostics(program);
  const formatted = ts.formatDiagnostics(diagnostics, {
    /** 在诊断中保留原始文件名 */
    getCanonicalFileName: (path) => path,
    /** 设置相对诊断路径的包根 */
    getCurrentDirectory: () => process.cwd(),
    /** 将诊断信息用换行符分隔 */
    getNewLine: () => "\n",
  });
  assert.equal(diagnostics.length, 0, formatted);
}

test("browser declarations cover login, recovery, logout and support sessions", () => {
  assertDeclarations("browser.mts", {
    target: ts.ScriptTarget.ES2022,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
    types: [],
  });
});

test("native declarations compile with official WeChat types and no DOM library", () => {
  assertDeclarations("wechat.mts", {
    target: ts.ScriptTarget.ES2020,
    lib: ["lib.es2020.d.ts"],
    types: ["miniprogram-api-typings"],
  });
});

test("browser API declarations cover every route and reject invalid payloads", () => {
  assertDeclarations("api.mts", {
    target: ts.ScriptTarget.ES2022,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
    types: [],
  });
});

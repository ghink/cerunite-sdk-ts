import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { createRequire } from "node:module";

const root = new URL("../", import.meta.url);
const invalidNativeExport = Object.freeze({
  code: "invalid_native_export",
  message: "native bundle exports a name that is not an identifier",
});
const notices = [
  ["core-js-pure", "../node_modules/core-js-pure/LICENSE"],
  // 发布的 jsrsasign 归档文件省略了相关通知，因此此处保留了官方的 11.1.4 文本
  ["jsrsasign", "./jsrsasign-LICENSE.txt"],
];

/** 使用模块格式标记 CommonJS 输出目录 */
async function markCommonJS() {
  await writeFile(new URL("dist/cjs/package.json", root), ' {"type":"commonjs"}\n');
}

/** 将原生条目及其依赖项打包到一个 CommonJS 文件中 */
async function bundleNative() {
  await build({
    absWorkingDir: fileURLToPath(root),
    entryPoints: ["dist/native.js"],
    inject: ["scripts/native-url.mjs"],
    bundle: true,
    platform: "neutral",
    mainFields: ["module", "main"],
    format: "cjs",
    target: "es2017",
    minify: true,
    legalComments: "external",
    outfile: "dist/native/index.js",
  });
  await mkdir(new URL("dist/native", root), { recursive: true });
  await writeFile(
    new URL("dist/native/package.json", root),
    JSON.stringify({ type: "commonjs", main: "index.js" }) + "\n",
  );
}

/** 编写一个 ESM 包装器，重新导出原生包中的每个名称 */
async function wrapNative() {
  const require = createRequire(import.meta.url);
  const names = Object.keys(require("../dist/native/index.js")).sort();
  if (names.some((name) => !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name))) return invalidNativeExport;
  await writeFile(
    new URL("dist/native/index.mjs", root),
    'import sdk from "./index.js";\n' +
      names.map((name) => `export const ${name} = sdk.${name};\n`).join(""),
  );
  return undefined;
}

/** 在单文件包旁边写入完整的依赖项通知 */
async function writeNotices() {
  const texts = await Promise.all(
    notices.map(
      async ([name, path]) => `${name}\n${await readFile(new URL(path, import.meta.url), "utf8")}`,
    ),
  );
  await writeFile(new URL("dist/native/THIRD_PARTY_NOTICES.txt", root), texts.join("\n\n"));
}

await markCommonJS();
await bundleNative();
const problem = await wrapNative();
await writeNotices();
if (problem) {
  console.error(problem.message);
  process.exitCode = 1;
}

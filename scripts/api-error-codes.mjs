import { readFile, writeFile } from "node:fs/promises";
import { backendFile, finish } from "./backend.mjs";

const root = new URL("../", import.meta.url);
const catalogue = new URL("api-error-codes.json", root);
const output = new URL("src/api-error-codes.ts", root);

/** 读取已发布的代码列表，如果代码不区分且有限制，则不进行读取 */
async function codeList(location) {
  const entries = JSON.parse(await readFile(location, "utf8"));
  const codes = Array.isArray(entries) ? entries.map((entry) => entry?.code) : [];
  const bounded = codes.every((code) => typeof code === "string" && /^[a-z0-9_]{1,64}$/.test(code));
  const distinct = new Set(codes).size === codes.length;
  return codes.length && bounded && distinct ? entries : undefined;
}

/** 将引用的代码包裹在缩进的行中，并限制每行的宽度 */
function wrapped(codes) {
  const lines = [];
  let line = " ";
  for (const code of codes) {
    const item = " " + JSON.stringify(code) + ",";
    if (line.length + item.length > 100) {
      lines.push(line);
      line = " ";
    }
    line += item;
  }
  return [...lines, line].join("\n");
}

/** 渲染生成的代码列表声明 */
function declarations(entries) {
  return [
    "// 由已发布的 API 错误码生成",
    "",
    "/** 列出 JSON API 发布的稳定错误码 */",
    "// prettier-ignore",
    `export const apiErrorCodes = [\n${wrapped(entries.map((entry) => entry.code))}\n] as const;`,
    "",
    "/** 表示 JSON API 发布的稳定错误码 */",
    "export type ApiErrorCode = (typeof apiErrorCodes)[number];",
    "",
    "const known: ReadonlySet<string> = new Set(apiErrorCodes);",
    "",
    "/** 判断当前版本的 SDK 是否识别该错误码 */",
    "export function isApiErrorCode(value: unknown): value is ApiErrorCode {",
    '  return typeof value === "string" && known.has(value);',
    "}",
    "",
  ].join("\n");
}

/** 将仓库列表与其声明以及已发布的服务器列表进行比较 */
async function check() {
  const entries = await codeList(catalogue);
  if (!entries) return "api error code list is not a list of distinct bounded codes";
  if ((await readFile(output, "utf8")) !== declarations(entries))
    return "api error code list differs from generated declarations";
  const backend = backendFile("contracts/error-codes.json");
  if (!backend.path) return backend.problem;
  if (JSON.stringify(await codeList(backend.path)) !== JSON.stringify(entries))
    return "api error code list differs from the published server list";
  return undefined;
}

/** 将已发布的列表复制到仓库中，并重新生成其声明 */
async function generate() {
  const backend = backendFile("contracts/error-codes.json");
  if (backend.problem) return backend.problem;
  const entries = await codeList(backend.path ?? catalogue);
  if (!entries) return "api error code list is not a list of distinct bounded codes";
  await writeFile(catalogue, JSON.stringify(entries, null, 2) + "\n");
  await writeFile(output, declarations(entries));
  return undefined;
}

finish(await (process.argv.includes("--check") ? check() : generate()));

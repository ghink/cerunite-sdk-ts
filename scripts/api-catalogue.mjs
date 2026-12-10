import { format, resolveConfig } from "prettier";
import { readFile, writeFile } from "node:fs/promises";
import { backendFile, finish } from "./backend.mjs";

const root = new URL("../", import.meta.url);
const output = new URL("src/api-operations.ts", root);
const prefix = "/api/v1";

/** 渲染路由目录中的操作声明 */
async function declarations(routes) {
  const entries = Object.entries(routes).map(
    ([name, route]) => `  ${JSON.stringify(name)}: ${JSON.stringify(route)}`,
  );

  // 每个路由只保留一个声明，并将类型别名放在目录下方
  return format(
    [
      "// 由已注册的 API 契约生成",
      "",
      "/** 列出已注册的浏览器 JSON API 操作 */",
      "// prettier-ignore",
      "export const apiOperations = {",
      entries.join(",\n"),
      "} as const",
      "",
      "/** 表示已注册的 JSON API 操作名称 */",
      "export type ApiOperation = keyof typeof apiOperations",
      "",

      "/** 提取操作所需的路径参数 */",
      "type PathParameters<P extends string> = P extends `${string}:${infer Tail}`",
      "  ? Tail extends `${infer Key}/${infer Rest}` ? Key | PathParameters<Rest> : Tail",
      "  : never",
      "",
      "/** 定义操作所需的路径参数 */",
      "export type OperationParameters<K extends ApiOperation> =",
      "  Record<PathParameters<typeof apiOperations[K]['path']>, string>",
      "",
    ].join("\n"),
    { ...(await resolveConfig(root)), parser: "typescript" },
  );
}

/** 标识由已注册的中间件验证的会话凭证 */
function registeredAudience(guards) {
  if (guards.includes("handler/middleware.RequireElevation")) return "account";
  return guards.includes("transport/browser.AdminAudience") ? "admin" : "account";
}

/** 列出后端记录的浏览器方法、路径和会话受众 */
async function registered(manifest) {
  const routes = JSON.parse(await readFile(manifest, "utf8"));
  return routes
    .filter((route) => route.path.startsWith(prefix + "/"))
    .map(
      (route) =>
        `${route.method} ${route.path.slice(prefix.length)} ${registeredAudience(route.guards)}`,
    )
    .sort();
}

/** 将目录与其生成的声明以及后端注册的路由进行比较 */
async function check(routes) {
  if ((await readFile(output, "utf8")) !== (await declarations(routes)))
    return "api catalogue differs from generated declarations";
  const backend = backendFile("internal/handler/testdata/routes.json");
  if (!backend.path) return backend.problem;

  const catalogued = Object.values(routes).map(
    (route) => `${route.method} ${route.path} ${route.audience}`,
  );
  const actual = await registered(backend.path);
  if (JSON.stringify(actual) !== JSON.stringify(catalogued.sort()))
    return "api catalogue differs from registered routes or session audiences";
  return undefined;
}

const routes = JSON.parse(await readFile(new URL("api-routes.json", root), "utf8"));
if (process.argv.includes("--check")) finish(await check(routes));
else await writeFile(output, await declarations(routes));

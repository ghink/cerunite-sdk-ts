import { existsSync } from "node:fs";
import { resolve } from "node:path";

/** 指定需要与后端进行强制比较的选项 */
const required = "--backend";

/** 查找由 CERUNITE_CORE_ROOT 指定的后端文件，如果没有指定后端则查找不存在的文件 */
export function backendFile(relative) {
  const selected = process.env.CERUNITE_CORE_ROOT;

  if (selected) {
    const path = resolve(selected, relative);
    if (existsSync(path)) return { path };
    return {
      problem: `CERUNITE_CORE_ROOT names no backend source: ${relative} is missing`,
    };
  }

  if (process.argv.includes(required))
    return {
      problem: `set CERUNITE_CORE_ROOT to compare ${relative} with the backend`,
    };
  process.stdout.write(`Skipped ${relative}: no backend source is named by CERUNITE_CORE_ROOT\n`);
  return {};
}

/** 报告脚本发现的问题（如果有），并导致流程失败 */
export function finish(problem) {
  if (!problem) return;
  console.error(problem);
  process.exitCode = 1;
}

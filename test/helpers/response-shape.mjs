import { readFile } from "node:fs/promises";
import * as shape from "./shape.mjs";

const recorded = JSON.parse(
  await readFile(new URL("../../api-shapes.json", import.meta.url), "utf8"),
);

/** 列出了一个值与已记录的形状之间的差异，通过路径为每个差异命名 */
export function mismatches(value, declared, path = "$", models = recorded.models) {
  return shape.mismatches(value, declared, path, models);
}

/** 列出了值所持有的结构集合，按照契约中的路径进行排序，并说明每个集合是否包含某个条目 */
export function collections(value, declared, path = "$", models = recorded.models) {
  return shape.collections(value, declared, path, models);
}

/** 列出某个操作返回的结构体集合，以及每个集合是否包含条目 */
export function responseCollections(operation, value) {
  const declared = recorded.responses[operation];
  return declared ? collections(value, declared, operation) : [];
}

/** 列出操作的响应与其 SDK 声明的功能有何不同 */
export function responseMismatches(operation, value) {
  const declared = recorded.responses[operation];
  if (!declared) return [`${operation}: no recorded response shape`];
  return mismatches(value, declared, operation);
}

/** 列出所有有记录响应类型的操作 */
export function recordedOperations() {
  return Object.keys(recorded.responses);
}

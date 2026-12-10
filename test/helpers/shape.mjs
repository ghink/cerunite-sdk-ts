/** 检查值是否为 JSON 对象，并排除数组 */
function plainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 列出了集合中的条目与单个条目的形状有何不同 */
function entryMismatches(entries, shape, path, models) {
  return entries.flatMap(([key, value]) => mismatches(value, shape, `${path}[${key}]`, models));
}

/** 列出一个值缺少的必需属性，即它不应该拥有的属性，以及另一个形状的属性 */
function objectMismatches(value, properties, path, models) {
  if (!plainObject(value)) return [`${path}: expected an object`];
  const found = [];

  for (const [name, property] of Object.entries(properties)) {
    if (!(name in value)) {
      if (!property.optional) found.push(`${path}.${name}: missing`);
      continue;
    }
    found.push(...mismatches(value[name], property.shape, `${path}.${name}`, models));
  }

  for (const name of Object.keys(value))
    if (!(name in properties)) found.push(`${path}.${name}: undeclared`);
  return found;
}

/** 列出与联合替代方案相比，某个值最接近的匹配差异 */
function unionMismatches(value, alternatives, path, models) {
  let closest;
  let distance = Infinity;

  for (const alternative of alternatives) {
    const found = mismatches(value, alternative, path, models);
    if (!found.length) return found;

    // 另一种完全不同的选择距离更远，与其说它在其成员上有所不同
    const otherKind = found.some((entry) => entry.startsWith(path + ": "));
    const score = found.length + (otherKind ? 1000 : 0);
    if (score < distance) [closest, distance] = [found, score];
  }

  return closest;
}

/** 列出一个值与结构化形状的差异 */
function structuredMismatches(value, shape, path, models) {
  if ("const" in shape)
    return value === shape.const ? [] : [`${path}: expected ${JSON.stringify(shape.const)}`];
  if (shape.model) return mismatches(value, models[shape.model], path, models);
  if (shape.anyOf) return unionMismatches(value, shape.anyOf, path, models);
  if (shape.object) return objectMismatches(value, shape.object, path, models);

  if (shape.array) {
    if (!Array.isArray(value)) return [`${path}: expected an array`];
    return entryMismatches([...value.entries()], shape.array, path, models);
  }

  if (!plainObject(value)) return [`${path}: expected an object`];
  return entryMismatches(Object.entries(value), shape.record, path, models);
}

/** 列出了一个值与声明值的差异，通过路径为每个差异命名 */
export function mismatches(value, shape, path, models) {
  if (shape === "any") return [];
  if (shape === "null") return value === null ? [] : [`${path}: expected null`];
  if (shape === "blob") return value instanceof Blob ? [] : [`${path}: expected a binary body`];
  if (typeof shape === "string")
    return typeof value === shape ? [] : [`${path}: expected ${shape}`];
  return structuredMismatches(value, shape, path, models);
}

/** 通过它命名的模型来解析一个形状 */
function resolved(shape, models) {
  return shape?.model ? resolved(models[shape.model], models) : shape;
}

/** 报告一个形状是否声明了成员，无论是直接声明还是通过其他替代方案或条目声明 */
function structured(shape, models, depth = 0) {
  const plain = resolved(shape, models);
  if (typeof plain === "string" || depth > 6 || "const" in plain) return false;
  if (plain.object) return true;
  const inner = plain.anyOf ?? [plain.array ?? plain.record];
  return inner.some((entry) => structured(entry, models, depth + 1));
}

/** 列出了值所持有的结构集合，按照契约中的路径进行排序，并说明每个集合是否包含某个条目 */
export function collections(value, shape, path, models) {
  const plain = resolved(shape, models);
  if (typeof plain === "string" || "const" in plain) return [];

  if (plain.anyOf) {
    const matching = plain.anyOf.find((entry) => !mismatches(value, entry, path, models).length);
    return matching ? collections(value, matching, path, models) : [];
  }

  if (plain.object) {
    if (!plainObject(value)) return [];
    return Object.entries(plain.object).flatMap(([name, property]) =>
      name in value ? collections(value[name], property.shape, `${path}.${name}`, models) : [],
    );
  }

  // 没有条目的集合无法说明其包含的成员的信息
  const entry = plain.array ?? plain.record;
  if (!structured(entry, models) || typeof value !== "object" || value === null) return [];
  const entries = Object.values(value);
  const inner = `${path}${plain.array ? "[]" : "{}"}`;
  const nested = entries.flatMap((item) => collections(item, entry, inner, models));
  return [{ path: inner, filled: entries.length > 0 }, ...nested];
}

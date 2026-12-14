import { format, resolveConfig } from "prettier";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { finish } from "./backend.mjs";

const root = new URL("../", import.meta.url);
const modelPath = fileURLToPath(new URL("src/api-models.ts", root));
const contractPath = fileURLToPath(new URL("src/api-contracts.ts", root));
const program = ts.createProgram([modelPath, contractPath], {
  strict: true,
  noEmit: true,
});
const checker = program.getTypeChecker();
const models = {};
const open = new Set();
const operationMaps = new Set(["ApiResponses", "ApiBodies", "ApiQueries"]);

/** 检查固定的 JSON 字段名，跳过用 SDK 操作名索引的接口目录 */
function checkJSONFields(node) {
  if (ts.isPropertySignature(node) && !operationMaps.has(node.parent.name?.text)) {
    const field = node.name.text;
    if (!/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(field)) {
      const source = node.getSourceFile();
      const { line } = source.getLineAndCharacterOfPosition(node.getStart());
      finish(`${source.fileName}:${line + 1} JSON field "${field}" must use snake_case`);
    }
  }
  ts.forEachChild(node, checkJSONFields);
}

/** 检查某个类型是否携带了给定的检查标志之一 */
function flagged(type, flags) {
  return (type.flags & flags) !== 0;
}

/** 描述一种原始类型或字面类型，对于结构化类型则不会返回任何内容 */
function scalarShape(type) {
  if (flagged(type, ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return "any";
  if (flagged(type, ts.TypeFlags.Null)) return "null";
  if (flagged(type, ts.TypeFlags.BooleanLike)) return "boolean";
  if (type.isStringLiteral() || type.isNumberLiteral()) return { const: type.value };
  if (flagged(type, ts.TypeFlags.StringLike)) return "string";
  if (flagged(type, ts.TypeFlags.NumberLike)) return "number";
  return undefined;
}

/** 描述了一个联合的替代方案，省略了可选值的缺失情况 */
function unionShape(type) {
  const present = type.types.filter((member) => !flagged(member, ts.TypeFlags.Undefined));
  const shapes = [];

  for (const member of present) {
    const shape = JSON.stringify(typeShape(member));
    if (!shapes.includes(shape)) shapes.push(shape);
  }

  const alternatives = shapes.map((shape) => JSON.parse(shape));
  return alternatives.length === 1 ? alternatives[0] : { anyOf: alternatives };
}

/** 描述了对象类型的声明属性，以及这些属性是否可能缺失 */
function objectShape(type) {
  const properties = {};

  for (const property of checker.getPropertiesOfType(type)) {
    const optional = (property.flags & ts.SymbolFlags.Optional) !== 0;
    const shape = typeShape(checker.getTypeOfSymbol(property));
    properties[property.name] = optional ? { optional: true, shape } : { shape };
  }

  return { object: properties };
}

/** 为模型模块声明的类型命名，对于未声明的类型则返回空值 */
function modelName(type) {
  const symbol = type.aliasSymbol ?? type.symbol;
  const declaration = symbol?.declarations?.[0];
  if (!declaration || declaration.getSourceFile().fileName !== modelPath) return undefined;
  if (!ts.isInterfaceDeclaration(declaration) && !ts.isTypeAliasDeclaration(declaration))
    return undefined;
  return checker.typeToString(type);
}

/** 描述一种对象类型为映射、二进制体或一组属性 */
function structureShape(type) {
  if (type.symbol?.name === "Blob") return "blob";
  const index = checker.getIndexInfoOfType(type, ts.IndexKind.String);
  if (index && !checker.getPropertiesOfType(type).length) return { record: typeShape(index.type) };
  return objectShape(type);
}

/** 描述一个类型，模型模块会对其进行一次命名并以其名称进行引用 */
function namedShape(type, name) {
  if (open.has(name)) return "any";

  if (!(name in models)) {
    open.add(name);
    models[name] = type.isUnion() ? unionShape(type) : structureShape(type);
    open.delete(name);
  }

  return { model: name };
}

/** 描述 TypeScript 类型所允许的 JSON 值 */
function typeShape(type) {
  const scalar = scalarShape(type);
  if (scalar !== undefined) return scalar;
  if (checker.isArrayType(type)) return { array: typeShape(checker.getTypeArguments(type)[0]) };

  const name = modelName(type);
  if (name) return namedShape(type, name);
  if (type.isUnion()) return unionShape(type);
  return structureShape(type);
}

/** 描述契约接口所声明的每个操作的响应 */
function responseShapes() {
  const contracts = program.getSourceFile(contractPath);
  const declaration = contracts.statements.find(
    (statement) => statement.name?.text === "ApiResponses",
  );
  const responses = {};

  for (const property of checker.getPropertiesOfType(checker.getTypeAtLocation(declaration)))
    responses[property.name] = typeShape(checker.getTypeOfSymbol(property));

  return responses;
}

/** 选择凭证发放操作所需的投递字段 */
function credentialFields(fields) {
  const secrets = [
    "token",
    "client_secret",
    "recovery_codes",
    "secret",
    "initial_password",
    "subject_token",
  ];
  if (!fields || !secrets.some((name) => Object.hasOwn(fields, name))) return;
  if (fields.client_secret?.optional)
    return {
      client_id: "string",
      kind: "clientKind",
      client_secret: "clientSecret",
    };

  const result = {};
  for (const [name, { shape, optional }] of Object.entries(fields)) {
    if (optional) continue;
    const identifier = ["uid", "id", "client_id"].find((key) => models[shape.model]?.object?.[key]);
    if (shape === "string" || shape === "number") result[name] = shape;
    else if (shape.array === "string") result[name] = "strings";
    else if (identifier) result[name] = identifier;
    else finish("Unrecognised issued credential field " + name);
  }
  return result;
}

/** 渲染两个 SDK 共享的凭据投递验证 */
function credentialSource(responses) {
  const rules = {};
  for (const [name, response] of Object.entries(responses)) {
    const fields = credentialFields(response.object);
    if (fields) rules[name] = fields;
  }
  // Go 生成器将初始化器视为一个 JSON 目录
  return (
    "// 由已注册的 API 契约生成\n\n" +
    "/** 列出每种凭据签发响应的必填字段 */\n" +
    "// prettier-ignore\n" +
    "export const issuedFields = " +
    JSON.stringify(rules, null, 2) +
    " as const;\n"
  );
}

checkJSONFields(program.getSourceFile(modelPath));
checkJSONFields(program.getSourceFile(contractPath));
if (process.exitCode) process.exit(process.exitCode);

const responses = responseShapes();
const sorted = Object.fromEntries(
  Object.keys(models)
    .sort()
    .map((name) => [name, models[name]]),
);
const source = JSON.stringify({ responses, models: sorted }, null, 2) + "\n";
for (const [name, contents] of [
  ["api-shapes.json", source],
  [
    "src/internal/issued-fields.ts",
    await format(credentialSource(responses), {
      ...(await resolveConfig(root)),
      parser: "typescript",
    }),
  ],
]) {
  const output = new URL(name, root);
  if (!process.argv.includes("--check")) await writeFile(output, contents);
  else if ((await readFile(output, "utf8")) !== contents)
    finish("api response shapes differ from the declared contracts in " + name);
}

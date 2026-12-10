import { issuedFields } from "./issued-fields.js";

/** 检查一个非空已发布的数值，但不改变其内容 */
function present(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/** 验证声明的投递字段与其预期的协议类型是否一致 */
function validField(field: unknown, rule: string, kind: unknown): boolean {
  switch (rule) {
    case "string":
      return present(field);
    case "clientKind":
      return field === "public" || field === "confidential";
    case "clientSecret":
      return (kind === "public" && field === undefined) || present(field);
    case "strings":
      return Array.isArray(field) && field.length > 0 && field.every(present);
    case "number":
      return typeof field === "number" && Number.isSafeInteger(field) && field > 0;
    case "id":
    case "client_id":
    case "uid":
      return (
        !!field && typeof field === "object" && present((field as Record<string, unknown>)[rule])
      );
    default:
      return false;
  }
}

/** 在将数据返回给调用者之前，先验证已注册的凭据投递 */
export function validIssuedResponse(operation: string | undefined, data: unknown): boolean {
  if (!operation || !Object.hasOwn(issuedFields, operation)) return true;
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  const value = data as Record<string, unknown>;
  const fields = issuedFields[operation as keyof typeof issuedFields];
  return Object.entries(fields).every(([key, rule]) => validField(value[key], rule, value.kind));
}

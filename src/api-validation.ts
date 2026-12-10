/** 标识被拒绝的数据库模式字段，但不保留其提交的数值 */
export interface ApiFieldValidation {
  /** 标识有界配置字段路径 */
  readonly field: string;
  /** 当约束有界限时，给出包含最小值 */
  readonly minimum?: number;
  /** 当约束有界限时，给出包含性的最大值 */
  readonly maximum?: number;
  /** 标识用于包含范围的度量标准 */
  readonly unit?: "number" | "characters" | "bytes" | "items";
}

/** 仅复制有效的字段路径和完整的有界约束 */
export function parseFieldValidation(value: unknown): Readonly<ApiFieldValidation> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { field, minimum, maximum, unit } = value as Record<string, unknown>;
  if (
    typeof field !== "string" ||
    field.length > 128 ||
    !/^[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*$/.test(field)
  )
    return undefined;

  if (minimum === undefined && maximum === undefined && unit === undefined)
    return Object.freeze({ field });

  // 校验范围和单位后才把字段错误交给表单，避免界面拿到无法解释的约束
  if (
    typeof minimum !== "number" ||
    typeof maximum !== "number" ||
    !Number.isSafeInteger(minimum) ||
    !Number.isSafeInteger(maximum) ||
    minimum > maximum ||
    (unit !== "number" && unit !== "characters" && unit !== "bytes" && unit !== "items")
  )
    return undefined;
  return Object.freeze({ field, minimum, maximum, unit });
}

/** 从错误载荷中选择明确的验证元数据 */
export function responseFieldValidation(data: unknown): Readonly<ApiFieldValidation> | undefined {
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined;
  return parseFieldValidation((data as Record<string, unknown>).validation);
}

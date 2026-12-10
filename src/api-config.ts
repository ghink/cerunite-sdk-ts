import type { PublicConfig } from "./api-models.js";
import { ApiError, ErrApiResponse } from "./api-errors.js";

const textFields = [
  "brand_logo_url",
  "brand_logo_light_url",
  "brand_favicon_url",
  "brand_tagline",
  "default_locale",
  "terms_url",
  "privacy_url",
  "account_url",
];
const translationFields = ["brand_name_i18n", "brand_tagline_i18n"];
const flagFields = ["registration", "email_enabled", "sms_enabled", "avatar_upload_enabled"];

/** 验证一个空或将语言标签映射到文本的翻译映射 */
function translations(value: unknown): boolean {
  return (
    value === null ||
    (typeof value === "object" &&
      !Array.isArray(value) &&
      Object.values(value as Record<string, unknown>).every((text) => typeof text === "string"))
  );
}

/** 检查一个为空或指定了提供者和公钥的 CAPTCHA 设置 */
function captchaSetting(value: unknown): boolean {
  if (value === null) return true;
  const captcha = value as Record<string, unknown> | undefined;
  return (
    !!captcha &&
    (captcha.provider === "turnstile" || captcha.provider === "geetest") &&
    typeof captcha.public_key === "string" &&
    !!captcha.public_key.trim()
  );
}

/** 查找第一个不符合其约定的公共配置字段 */
function invalidField(value: Record<string, unknown>): string | undefined {
  if (typeof value.brand_name !== "string" || !value.brand_name.trim()) return "brand_name";
  const field =
    textFields.find((key) => typeof value[key] !== "string") ??
    translationFields.find((key) => !translations(value[key])) ??
    flagFields.find((key) => typeof value[key] !== "boolean");
  if (field) return field;

  if (!captchaSetting(value.captcha)) return "captcha";
  const length = value.password_min_length;
  if (typeof length !== "number" || !Number.isInteger(length) || length < 12)
    return "password_min_length";
  return undefined;
}

/** 在显示页面之前，验证品牌和身份验证设置 */
export function validatePublicConfig(input: unknown): PublicConfig {
  const operation = "api.configuration";
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new ApiError(ErrApiResponse, { operation });
  const resourceID = invalidField(input as Record<string, unknown>);
  if (resourceID) throw new ApiError(ErrApiResponse, { operation, resourceID });
  return input as PublicConfig;
}

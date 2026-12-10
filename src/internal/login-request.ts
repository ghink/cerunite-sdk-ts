import { isRecord } from "./values.js";
import { ErrInputInvalid, SdkError } from "../errors.js";
import type { LoginOptions, LoginPrompt } from "./contracts.js";
import { validScopes } from "./values.js";

const prompts: readonly LoginPrompt[] = ["none", "login", "consent", "select_account"];
const languageTag = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/;

/** 包含经过验证的授权参数和本地保留的登录状态 */
export type LoginRequest = {
  /** 列出已验证的身份作用域 */
  scopes: string[];
  /** 包含可选的授权请求参数 */
  parameters: Record<string, string>;
  /** 限制接受的身份验证时间（以秒为单位） */
  maxAge?: number | undefined;
  /** 携带不透明的应用状态，该状态保存在授权请求之外 */
  appState?: string | undefined;
};

/** 拒绝调用应用程序提供的错误登录选项 */
function rejectOption(name: string): never {
  throw new SdkError(ErrInputInvalid, {
    operation: "login.begin",
    resourceID: name,
  });
}

/** 验证建议给签发方的登录标识符 */
function hintOption(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (
    typeof value !== "string" ||
    !value ||
    value.length > 320 ||
    // eslint-disable-next-line no-control-regex -- 该协议明确排除了 ASCII 控制字符
    /[\u0000-\u001f\u007f]/.test(value)
  )
    rejectOption("loginHint");
  return value;
}

/** 验证首选的接口语言，并按优先级顺序将它们组合 */
function localesOption(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.length > 8 ||
    new Set(value).size !== value.length ||
    value.some((tag) => typeof tag !== "string" || !languageTag.test(tag))
  )
    rejectOption("uiLocales");
  return value.join(" ");
}

/** 验证最大身份验证时长，单位为秒 */
function ageOption(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > 2147483647)
    rejectOption("maxAge");
  return value;
}

/** 验证为应用保留的有界不透明状态 */
function stateOption(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > 4096) rejectOption("appState");
  return value;
}

/** 验证登录选项，并将它们映射到授权请求参数 */
export function loginRequest(options: LoginOptions): LoginRequest {
  if (!isRecord(options)) rejectOption("options");
  const parameters: Record<string, string> = {};

  // 将提供的每个选项映射到其标准的授权参数
  if (options.prompt !== undefined) {
    if (!prompts.includes(options.prompt)) rejectOption("prompt");
    parameters.prompt = options.prompt;
  }
  const hint = hintOption(options.loginHint);
  if (hint !== undefined) parameters.login_hint = hint;
  const locales = localesOption(options.uiLocales);
  if (locales !== undefined) parameters.ui_locales = locales;
  const maxAge = ageOption(options.maxAge);
  if (maxAge !== undefined) parameters.max_age = String(maxAge);

  return {
    scopes: validScopes(options.scopes ?? ["openid", "profile"], {
      operation: "login.begin",
      resourceID: "scopes",
    }),
    parameters,
    maxAge,
    appState: stateOption(options.appState),
  };
}

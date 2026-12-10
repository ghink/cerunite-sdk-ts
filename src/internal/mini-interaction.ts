import { ErrResponseInvalid, SdkError, type SdkErrorContext } from "../errors.js";
import type {
  MiniInteraction,
  MiniInteractionBranding,
  MiniInteractionClient,
} from "./contracts.js";

const brandingFields = [
  "display_name",
  "logo_url",
  "dark_logo_url",
  "terms_url",
  "privacy_url",
] as const;

/** 读取响应对象中的可选字段，并拒绝类型错误的值 */
class Fields {
  /** 将读取器绑定到一个响应对象和一个失败的操作 */
  constructor(
    private readonly data: Record<string, unknown>,
    private readonly context: SdkErrorContext,
  ) {}
  /** 拒绝带有稳定无效响应类别的响应 */
  private reject(): never {
    throw new SdkError(ErrResponseInvalid, this.context);
  }
  /** 读取一个可选的有限字符串 */
  text(name: string): string | undefined {
    const value = this.data[name];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "string" || value.length > 4096) this.reject();
    return value;
  }
  /** 读取一个必需的非空有界字符串 */
  required(name: string): string {
    const value = this.text(name);
    if (!value) return this.reject();
    return value;
  }
  /** 读取一个可选的嵌套对象 */
  object(name: string): Fields | undefined {
    const value = this.data[name];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "object" || Array.isArray(value)) this.reject();
    return new Fields(value as Record<string, unknown>, this.context);
  }
  /** 读取一个可选的有限字符串列表 */
  list(name: string): string[] | undefined {
    const value = this.data[name];
    if (value === undefined || value === null) return undefined;
    if (
      !Array.isArray(value) ||
      value.length > 32 ||
      value.some((item) => typeof item !== "string")
    )
      this.reject();
    return [...(value as string[])];
  }
  /** 读取可选的翻译映射，该映射可能为 null */
  translations(name: string): Record<string, string> | null | undefined {
    const value = this.data[name];
    if (value === undefined || value === null) return value;
    const entries = this.object(name)?.data ?? this.reject();
    if (Object.values(entries).some((item) => typeof item !== "string")) this.reject();
    return { ...(entries as Record<string, string>) };
  }
}

/** 在省略了值之后，对验证过的协议字段进行描述 */
type PresentFields<T> = {
  [K in keyof T as undefined extends T[K] ? never : K]: T[K];
} & {
  [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<T[K], undefined>;
};

/** 移除缺失的成员，仅保留签发方提供的内容 */
function compact<T extends object>(value: T): PresentFields<T> {
  const entries = Object.entries(value).filter(([, item]) => item !== undefined);
  return Object.fromEntries(entries) as PresentFields<T>;
}

/** 复制已验证的应用外观和策略链接 */
function brandingView(fields: Fields | undefined): MiniInteractionBranding | undefined {
  if (!fields) return undefined;
  const branding: MiniInteractionBranding = compact({
    display_name_i18n: fields.translations("display_name_i18n"),
  });
  for (const name of brandingFields) {
    const value = fields.text(name);
    if (value !== undefined) branding[name] = value;
  }
  return branding;
}

/** 复制在交互中显示的已验证的应用程序 */
function clientView(fields: Fields | undefined): MiniInteractionClient | undefined {
  if (!fields) return undefined;
  return compact({
    client_id: fields.required("client_id"),
    name: fields.text("name") ?? "",
    name_i18n: fields.translations("name_i18n"),
    branding: brandingView(fields.object("branding")),
  });
}

/** 复制待处理的原生交互响应中经过验证的成员 */
export function interactionView(
  data: Record<string, unknown>,
  context: SdkErrorContext,
): MiniInteraction {
  const fields = new Fields(data, context);
  const account = fields.object("account");
  return compact({
    status: "pending" as const,
    step: data.step as MiniInteraction["step"],
    identifier: fields.text("identifier"),
    challenge_id: fields.text("challenge_id"),
    confirmation_token: fields.text("confirmation_token"),
    platform: fields.text("platform"),
    scopes: fields.list("scopes"),
    client: clientView(fields.object("client")),
    account: account && {
      uid: account.required("uid"),
      display_name: account.text("display_name") ?? "",
    },
  });
}

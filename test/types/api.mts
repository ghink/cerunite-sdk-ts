import {
  CeruniteAPI,
  type ApiError,
  type ApiErrorCode,
  type ApiOperation,
  type ApiResponses,
  type AdminUserDetail,
  type ApplicationBranding,
} from "../../dist/api.js";
import type { MiniInteractionBranding } from "../../dist/index.js";

/** 需要编译时断言 */
type Assert<T extends true> = T;
/** 验证每个已注册的操作都有一个响应契约 */
type ResponseCoverage = Assert<
  Exclude<ApiOperation, keyof ApiResponses> extends never ? true : false
>;
/** 验证没有响应契约指向已移除的路由 */
type RouteCoverage = Assert<Exclude<keyof ApiResponses, ApiOperation> extends never ? true : false>;
/** 标识已失去契约的响应 */
type UnknownResponses = {
  [K in ApiOperation]: unknown extends ApiResponses[K] ? K : never;
}[ApiOperation];
/** 验证每个操作都有明确的响应 */
type TypedCoverage = Assert<UnknownResponses extends never ? true : false>;

/** 验证原生品牌契约是否列出了与 API 品牌成员完全一致的成员 */
type BrandingMembers = Assert<
  [keyof MiniInteractionBranding] extends [keyof ApplicationBranding]
    ? [keyof ApplicationBranding] extends [keyof MiniInteractionBranding]
      ? true
      : false
    : false
>;
/** 验证 API 品牌是否符合原生品牌契约要求 */
type BrandingShape = Assert<ApplicationBranding extends MiniInteractionBranding ? true : false>;
/** 验证已知的故障代码是否缩小到生成的联合中 */
type KnownFailureCode = Assert<
  ApiError["knownErrorCode"] extends ApiErrorCode | undefined ? true : false
>;
/** 验证失败代码本身对新服务器仍然开放 */
type OpenFailureCode = Assert<string extends ApiError["errorCode"] ? true : false>;

const api = new CeruniteAPI({ baseURL: "https://id.example.test" });
const templates = { en: { subject: "Sign in", html: "<p>{{code}}</p>" } };
void api.call("patchAdminSettings", {
  body: { expected_revision: 1, code_mail_templates: templates },
});

void api.call("patchAdminClientsById", {
  params: { id: "client" },
  body: {
    messaging: {
      routes: { email: {}, sms: {} },
      sms_templates: null,
      code_mail_templates: templates,
    },
  },
});

const user: Promise<AdminUserDetail> = api.call("getAdminUsersByUid", {
  params: { uid: "abc123def456" },
});
void user;
void api.call("postAuthLogin", {
  body: { identifier: "user@example.test", password: "a password" },
});
void api.call("postAdminUsersByUidAvatar", {
  params: { uid: "abc123def456" },
  body: new Blob(),
  query: { expected_updated_at: "2026-11-11T00:00:00Z" },
});
// @ts-expect-error 需要管理员头像上传的修订版
void api.call("postAdminUsersByUidAvatar", {
  params: { uid: "abc123def456" },
  body: new Blob(),
});
// @ts-expect-error 需要管理员删除头像的修订版本
void api.call("deleteAdminUsersByUidAvatar", {
  params: { uid: "abc123def456" },
});
// @ts-expect-error 后端按用户筛选，不接受操作者字段
void api.call("getAdminAudit", { query: { actor: "abc123def456" } });
// @ts-expect-error 公共配置不接受查询过滤器
void api.call("getPublicConfig", { query: { page: 2 } });
void api.call("getAdminAuditExport", { timeoutMs: 90000 });
void api.call("getAdminUsers", {
  query: { sort: "name_ascending", page_size: 50 },
});
// @ts-expect-error 目录排序必须使用支持的值
void api.call("getAdminUsers", { query: { sort: "arbitrary" } });
void api.call("getAdminUsersByUid", {
  params: { uid: "abc123def456" },
  timeoutMs: 5000,
});
// @ts-expect-error 拒绝非数字形式的截止日期
void api.call("getAdminAuditExport", { timeoutMs: "slow" });
// @ts-expect-error 需要用户路径参数
void api.call("getAdminUsersByUid");
// @ts-expect-error 需要密码登录的实体
void api.call("postAuthLogin");
void api.call("postAuthLogin", {
  // @ts-expect-error 拒绝无效的密码类型
  body: { identifier: "user@example.test", password: 123 },
});
void api.call("postAccountAvatar", {
  // @ts-expect-error 图片上传必须提供图像字节，传入 JSON 对象应报错
  body: { url: "https://example.test/avatar" },
});
// @ts-expect-error 拒绝未注册的操作
void api.call("getAdminRoles");
// @ts-expect-error 读取操作不接受写操作体
void api.call("getAuthSession", { body: {} });

void api.call("patchAdminClientsById", {
  params: { id: "application" },
  body: { name: "Renamed" },
});
void api.call("patchAdminClientsById", {
  params: { id: "application" },
  body: { disabled: false, post_logout_redirect_uris: [] },
});
void api.call("patchAdminClientsById", {
  params: { id: "application" },
  body: {},
});
void api.call("postAdminClients", {
  // @ts-expect-error 创建需要完整的注册输入
  body: { name: "Incomplete" },
});
void api.call("patchAdminClientsById", {
  params: { id: "application" },
  // @ts-expect-error 小程序凭据使用其专用的更新路由
  body: { mini_program: { platform: "wechat", app_id: "example" } },
});

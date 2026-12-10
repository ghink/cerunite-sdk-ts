import sdk = require("@cerunite/sdk");
import api = require("@cerunite/sdk/api");
import mini = require("@cerunite/sdk/mini");
import native = require("@cerunite/sdk/native");

/** 需要编译时断言 */
type Assert<T extends true> = T;
/** 验证一个包装后的请求拒绝仍然保持其类别 */
type WrappedRequest = Assert<
  ReturnType<sdk.RequestError["withContext"]> extends sdk.RequestError ? true : false
>;
/** 验证包装后的 API 错误仍然保留其类别 */
type WrappedApi = Assert<
  ReturnType<api.ApiError["withResourceID"]> extends api.ApiError ? true : false
>;
/** 验证已知的故障代码是否缩小到生成的联合中 */
type KnownCode = Assert<
  api.ApiError["knownErrorCode"] extends api.ApiErrorCode | undefined ? true : false
>;

declare const failure: sdk.SdkError;
const status: number | undefined = failure.as(sdk.RequestError)?.status;
const pending: sdk.TokenVerificationError | undefined = sdk.errorAs(
  failure,
  sdk.TokenVerificationError,
);
const client: sdk.Client = mini.wechatClient(
  {
    issuer: "https://passport.example.test",
    clientID: "public-client",
    redirectURI: "https://business.example.test/callback",
  },
  {} as mini.WechatHTTPAPI & mini.WechatRandomAPI,
  { timeoutMs: 20000 },
);
const login: Promise<string> = client.beginLogin({
  prompt: "none",
  uiLocales: ["en-GB"],
  maxAge: 300,
  appState: "/",
});
const completion: Promise<sdk.LoginCompletion> = client.completeLogin("");
const branding: string | undefined = ({} as native.MiniInteraction).client?.branding?.terms_url;
// @ts-expect-error 登录要求传入选项对象，作用域数组不能作为位置参数
void client.beginLogin(["openid"]);
// @ts-expect-error 账号来源选项已被移除
const removed: sdk.Config["accountOrigin"] = undefined;
void [status, pending, login, completion, branding, removed];
/** 检查 CommonJS 入口导出的请求错误、API 错误和已知错误码类型 */
export type Checks = [WrappedRequest, WrappedApi, KnownCode];

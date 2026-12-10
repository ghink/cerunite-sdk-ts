import {
  wechatClient,
  wechatLoginCode,
  wechatRandomBytes,
  type Config,
  type ImpersonationSession,
  type MiniInteraction,
} from "../../dist/native.js";

const config: Omit<Config, "crypto" | "transport"> = {
  issuer: "https://passport.example.test",
  clientID: "public-client",
  redirectURI: "https://business.example.test/mini-callback",
};
// 无需进行类型转换或 DOM 声明，即可接受真实平台类型
const client = wechatClient(config, wx, { timeoutMs: 15000 });
// 原生登录使用平台临时码发起交互，领取完成后可以读取已验证的用户标识
declare const connectionID: string;
const login = await client.beginMiniLogin(connectionID, await wechatLoginCode(wx));
if (login.status === "pending") {
  await client.miniInteraction(login.transactionID, { action: "inspect" });
}
const result = await client.pollMiniLogin(login.transactionID);
if (result.status === "complete") {
  const subject: string = result.tokens.claims.sub;
  void subject;
}
void wechatRandomBytes(wx);
declare const support: ImpersonationSession;
// 这些流程必须使用已验证的 OIDC 令牌集，不能使用支持人员访问凭据
// @ts-expect-error 支持人员访问不提供 ID 令牌、刷新令牌或常规身份声明
void client.refresh(support);
// @ts-expect-error 非普通的 OIDC 会话
void client.userInfo(support);
// @ts-expect-error 支持在 RP 注销时没有 ID 令牌提示
void client.beginLogout(support, "https://business.example.test/logout");
declare const interaction: MiniInteraction;
const terms: string | undefined = interaction.client?.branding?.terms_url;
void terms;
// @ts-expect-error 账号来源选项已被移除
const removed: Config["accountOrigin"] = undefined;
void removed;

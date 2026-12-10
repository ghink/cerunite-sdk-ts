import {
  AuthorisationError,
  BrowserSessions,
  ErrConsentRequired,
  ErrInteractionRequired,
  ErrLoginRequired,
  browserClient,
} from "@cerunite/sdk";

const client = browserClient({
  issuer: "https://passport.example.test",
  clientID: "public-client",
  redirectURI: "https://business.example.test/callback",
  frontchannelLogoutURI: "https://business.example.test/frontchannel-logout",
});

// 发起登录并验证回调，业务状态随同一次事务返回
const destination = await client.beginLogin({
  scopes: ["openid", "profile", "offline_access"],
  uiLocales: ["zh-CN", "en"],
  appState: window.location.pathname,
});
window.location.assign(destination);
const callbackURL = window.location.href;
const { tokens, appState } = await client.completeLogin(callbackURL);
void appState;
await client.userInfo(tokens);

// 静默登录遇到需交互的协议错误时，客户端可沿用原业务状态
try {
  await client.beginLogin({ prompt: "none", appState });
  await client.completeLogin(callbackURL);
} catch (error) {
  if (!(error instanceof AuthorisationError)) throw error;
  const requiresInput = [ErrLoginRequired, ErrConsentRequired, ErrInteractionRequired].some(
    (fault) => error.is(fault),
  );
  if (requiresInput) await client.beginLogin({ appState: error.appState });
}

const sessions = new BrowserSessions(client, {
  /** 验证退出通知接受无参数的回调 */
  onLogout: () => undefined,
});
sessions.accept(tokens);
await sessions.userInfo();
await sessions.refresh();
sessions.handleFrontchannel(window.location.href);
sessions.close();

// 支持访问绑定工单中的目标和操作者，并返回独立的会话类型
declare const targetUID: string;
declare const operatorUID: string;
declare const ticket: string;
const flow = await client.beginImpersonation({
  subject: targetUID,
  actor: operatorUID,
  scopes: ["openid", "profile"],
});
const support = await client.completeImpersonation(flow.state, ticket);
await support.userInfo();
await support.close();

const loopbackHosts = ["localhost", "127.0.0.1", "[::1]"];

/** 列出授权响应中携带的参数 */
export const callbackFields = [
  "state",
  "code",
  "error",
  "error_description",
  "error_uri",
  "iss",
  "session_state",
] as const;

/** 修复了授权路由参数的格式错误和协议冲突问题 */
export function validAuthorisationQuery(url: URL): boolean {
  // 授权端点已有的查询串不能预置由 SDK 按本次登录生成的参数
  const reserved = [
    "client_id",
    "redirect_uri",
    "response_type",
    "response_mode",
    "scope",
    "state",
    "nonce",
    "code_challenge",
    "code_challenge_method",
    "prompt",
    "login_hint",
    "ui_locales",
    "max_age",
    "request",
    "request_uri",
  ];

  return (
    !/%(?![0-9a-f]{2})|;/i.test(url.search) &&
    !reserved.some((field) => url.searchParams.has(field))
  );
}

/** 匹配每个已注册查询参数的值和多重性 */
export function matchesFixedQuery(actual: URL, registered: URL): boolean {
  for (const key of new Set(registered.searchParams.keys())) {
    const expected = registered.searchParams.getAll(key);
    const values = actual.searchParams.getAll(key);
    if (
      values.length !== expected.length ||
      values.some((value, index) => value !== expected[index])
    )
      return false;
  }
  return true;
}

/** 验证一个地址是否包含主机名、没有凭据，并且使用允许的安全方案 */
export function trustedAddress(url: URL, allowLocalHTTP: boolean | undefined): boolean {
  const localHTTP =
    !!allowLocalHTTP && url.protocol === "http:" && loopbackHosts.includes(url.hostname);
  return (
    !url.username && !url.password && !!url.hostname && (url.protocol === "https:" || localHTTP)
  );
}

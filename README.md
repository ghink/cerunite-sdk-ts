# Cerunite TypeScript SDK

`@cerunite/sdk` 提供 OIDC 浏览器客户端，`@cerunite/sdk/api` 提供账号与管理 API，`@cerunite/sdk/native` 提供小程序登录适配器。

发布后用 `npm install @cerunite/sdk` 安装正式版，或用 `npm install @cerunite/sdk@next` 安装候选版。Git 标签决定 npm 包的版本，例如 `v0.1.0-rc1` 对应 `0.1.0-rc1`。GitHub Release 提供同一份 `.tgz`。本地开发可在本仓库执行 `npm ci && npm run build`。

`npm test` 检查公开类型与协议行为。登录回调、令牌刷新和小程序接入见配套手册 `Cerunite-docs/sdks.md`。

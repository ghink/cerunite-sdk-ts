// 由已注册的 API 契约生成

/** 列出每种凭据签发响应的必填字段 */
// prettier-ignore
export const issuedFields = {
  "postAccountPersonalTokens": {
    "token": "string",
    "credential": "id"
  },
  "postAccountPersonalTokensByIdRotate": {
    "token": "string",
    "credential": "id"
  },
  "postAccountRecoveryCodes": {
    "recovery_codes": "strings"
  },
  "postAccountTotpBegin": {
    "secret": "string",
    "uri": "string"
  },
  "postAccountTotpConfirm": {
    "recovery_codes": "strings",
    "csrf_token": "string",
    "user": "uid"
  },
  "postAdminManagementCredentials": {
    "credential": "client_id",
    "client_secret": "string"
  },
  "postAdminManagementCredentialsByIdRotate": {
    "credential": "client_id",
    "client_secret": "string"
  },
  "postAdminUsers": {
    "user": "uid",
    "initial_password": "string"
  },
  "postAdminUsersByUidImpersonations": {
    "impersonation": "id",
    "subject_token": "string",
    "subject_token_type": "string",
    "expires_in": "number"
  },
  "postAdminUsersByUidPassword": {
    "initial_password": "string"
  },
  "postAdminClients": {
    "client_id": "string",
    "kind": "clientKind",
    "client_secret": "clientSecret"
  },
  "postAdminClientsByIdRotateSecret": {
    "client_secret": "string"
  }
} as const;

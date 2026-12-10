import { isRecord } from "./values.js";
import {
  ErrAuthorisationDenied,
  ErrInputInvalid,
  ErrMiniInteractionInvalid,
  ErrResponseInvalid,
  ErrResultMismatch,
  ErrTransactionBusy,
  ErrTransactionInvalid,
  ErrTransactionMissing,
  SdkError,
} from "../errors.js";
import { interactionView } from "./mini-interaction.js";
import { string, validScopes } from "./values.js";
import type { Discovery, MiniInteractionInput, MiniInteraction, Tokens } from "./contracts.js";
import type { IssuerRuntime } from "./issuer.js";
import type { LoginFlow } from "./login-flow.js";
import type { TransactionManager, Transaction } from "./transaction-manager.js";

const actions = [
  "inspect",
  "restart",
  "send_code",
  "verify_code",
  "verify_mfa",
  "confirm_link",
  "confirm_create",
];
const steps = [
  "contact_required",
  "code_required",
  "mfa_required",
  "confirm_link",
  "confirm_create",
];
const opaque = /^[A-Za-z0-9_-]{43}$/;
const interacting = { operation: "mini.interaction" };

/** 选择本地操作如何加载其存储的事务 */
type TransactionUse = {
  /** 记录故障的 SDK 操作名称 */
  operation: string;
  /** 接受了一个已过截止日期的事务 */
  allowExpired?: boolean;
  /** 当没有存储事务记录时，直接返回结果，无需执行后续步骤 */
  optional?: boolean;
};

/** 验证由调用应用程序提供的有界文本参数 */
function textInput(value: unknown, name: string, max: number): string {
  if (typeof value !== "string" || !value || value.length > max)
    throw new SdkError(ErrInputInvalid, {
      operation: "mini.begin",
      resourceID: name,
    });
  return value;
}

/** 验证签发方返回的下一个交互阶段 */
function interactionStage(data: Record<string, unknown>): void {
  if (data.status !== "pending" || !steps.includes(String(data.step)))
    throw new SdkError(ErrResponseInvalid, interacting);
  const confirming = ["confirm_link", "confirm_create"].includes(String(data.step));
  if (
    confirming &&
    (!opaque.test(String(data.confirmation_token)) || typeof data.identifier !== "string")
  )
    throw new SdkError(ErrResponseInvalid, interacting);
  if (data.step === "confirm_create" && data.account)
    throw new SdkError(ErrResponseInvalid, interacting);
}

/** 管理平台账号关联及一次性使用的原生结果 */
export class NativeLogin {
  private busy = new Set<string>();
  /** 将原生交互与签发方的事务边界绑定 */
  constructor(
    private readonly runtime: IssuerRuntime,
    private readonly transactions: TransactionManager,
    private readonly login: LoginFlow,
  ) {}
  /** 以平台代码开始登录 */
  async beginMiniLogin(
    connectionID: string,
    platformCode: string,
    scopes = ["openid", "profile"],
  ): Promise<{
    transactionID: string;
    status: "pending" | "ready";
    expiresAt: number;
  }> {
    const context = { operation: "mini.begin" };
    const request = {
      connection_id: textInput(connectionID, "connectionID", 128),
      platform_code: textInput(platformCode, "platformCode", 2048),
      scopes: validScopes(scopes, { ...context, resourceID: "scopes" }),
    };
    const tx = await this.transactions.create("mini");

    const data = await this.post("/native/v1/login", context.operation, {
      client_id: this.runtime.config.clientID,
      ...request,
      redirect_uri: this.runtime.redirectURI,
      code_challenge: await this.transactions.challenge(tx.verifier),
      nonce: tx.nonce,
      state: tx.state,
    });

    // 将服务端返回的请求句柄绑定到本地事务，后续轮询继续使用同一笔登录
    tx.handle = string(data.request_handle, context, 43);
    if (
      !opaque.test(tx.handle) ||
      data.expires_in !== 600 ||
      !["pending", "ready"].includes(String(data.status))
    )
      throw new SdkError(ErrResponseInvalid, context);

    await this.transactions.save(tx);
    return {
      transactionID: tx.state,
      status: data.status as "pending" | "ready",
      expiresAt: tx.expiresAt,
    };
  }
  /** 向原生签发方端点发送一个 JSON 请求 */
  private post(
    path: string,
    operation: string,
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    return this.runtime.send({
      operation,
      url: this.runtime.issuer + path,
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    });
  }
  /** 构建将请求与其存储的事务关联起来的凭证字段 */
  private proof(tx: Transaction): Record<string, unknown> {
    return {
      request_handle: tx.handle,
      client_id: this.runtime.config.clientID,
      code_verifier: tx.verifier,
    };
  }
  /** 一次对一个已验证的存储本地事务执行一个操作 */
  private async withTransaction<T>(
    transactionID: string,
    use: TransactionUse,
    step: (tx: Transaction, key: string) => Promise<T>,
  ): Promise<T | undefined> {
    const context = { operation: use.operation };
    if (!opaque.test(transactionID)) throw new SdkError(ErrTransactionInvalid, context);
    if (this.busy.has(transactionID)) throw new SdkError(ErrTransactionBusy, context);
    this.busy.add(transactionID);

    try {
      // 每个小程序事务同时只处理一步，读取后核对保存的状态和回调地址
      const key = "mini:" + transactionID,
        raw = await this.transactions.read(key);
      if (!raw && use.optional) return undefined;
      const tx = this.transactions.check(raw, "mini", use.operation, use.allowExpired);
      if (
        tx.state !== transactionID ||
        tx.redirectURI !== this.runtime.redirectURI ||
        (!use.allowExpired && !tx.handle)
      )
        throw new SdkError(ErrTransactionInvalid, context);
      return await step(tx, key);
    } finally {
      this.busy.delete(transactionID);
    }
  }
  /** 提交本地账号关联交互 */
  async miniInteraction(
    transactionID: string,
    input: MiniInteractionInput,
  ): Promise<MiniInteraction> {
    const operation = "mini.interaction";
    if (!isRecord(input) || !actions.includes(input.action))
      throw new SdkError(ErrMiniInteractionInvalid, { operation });

    const view = await this.withTransaction(transactionID, { operation }, async (tx) => {
      const body = { ...input, ...this.proof(tx) };
      const data = await this.post("/native/v1/interaction", operation, body);
      if (data.status === "ready") return { status: "ready" } as const;
      interactionStage(data);
      return interactionView(data, interacting);
    });
    if (!view) throw new SdkError(ErrTransactionMissing, { operation });
    return view;
  }
  /** 完成原生登录的兑换 */
  async pollMiniLogin(
    transactionID: string,
  ): Promise<{ status: "pending" } | { status: "complete"; tokens: Tokens }> {
    const operation = "mini.poll";
    const result = await this.withTransaction(transactionID, { operation }, async (tx, key) => {
      const doc = await this.login.prepareExchange();
      const data = await this.post("/native/v1/result", operation, this.proof(tx));
      if (data.status === "pending") return { status: "pending" } as const;

      // 在签发方报告最终结果后，完成事务处理
      this.transactions.check(await this.transactions.consume(key), "mini", operation);
      return this.redeem(data, tx, doc);
    });
    if (!result) throw new SdkError(ErrTransactionMissing, { operation });
    return result;
  }
  /** 交换完成的原生结果的一次性代码 */
  private async redeem(
    data: Record<string, unknown>,
    tx: Transaction,
    doc: Discovery,
  ): Promise<{ status: "complete"; tokens: Tokens }> {
    const context = { operation: "mini.poll" };
    if (data.status === "denied") throw new SdkError(ErrAuthorisationDenied, context);
    if (
      data.status !== "complete" ||
      data.state !== tx.state ||
      data.redirect_uri !== tx.redirectURI ||
      data.expires_in !== 60
    )
      throw new SdkError(ErrResultMismatch, context);
    const tokens = await this.login.exchange(string(data.code, context), tx, doc);
    return { status: "complete", tokens };
  }
  /** 取消待处理的原生登录 */
  async cancelMiniLogin(transactionID: string): Promise<void> {
    const operation = "mini.cancel";
    await this.withTransaction(transactionID, { operation }, async (tx, key) => {
      const result = await this.post("/native/v1/cancel", operation, this.proof(tx));
      if (result.status !== "denied") throw new SdkError(ErrResponseInvalid, { operation });
      await this.transactions.consume(key);
    });
  }
  /** 在不联系签发方的情况下，删除存储的本地事务 */
  async forgetMiniLogin(transactionID: string): Promise<void> {
    await this.withTransaction(
      transactionID,
      { operation: "mini.forget", allowExpired: true, optional: true },
      async (_, key) => {
        await this.transactions.consume(key);
      },
    );
  }
}

import {
  ErrCryptoError,
  ErrSecureRandomUnavailable,
  ErrTransactionInvalid,
  ErrTransactionMissing,
  ErrTransactionStorageUnavailable,
  SdkError,
  errorAs,
} from "../errors.js";
import { base64url, utf8 } from "./values.js";
import type { IssuerRuntime } from "./issuer.js";
import { MemoryTransactions, type TransactionStore } from "../transactions.js";

/** 包含与签发方相关的协议事务证据 */
export type Transaction = {
  purpose: "login" | "mini" | "logout" | "impersonation";
  issuer: string;
  clientID: string;
  redirectURI: string;
  verifier: string;
  nonce: string;
  state: string;
  expiresAt: number;
  handle?: string;
  subject?: string;
  actor?: string;
  scopes?: string[];
  /** 设置登录接受的最早身份验证时间，以 Unix 秒为单位 */
  authenticatedAfter?: number;
  /** 在登录完成后返回不透明的应用状态 */
  appState?: string;
};

/** 只转换事务本身的字段，保留应用传入的状态 */
function encodeTransaction(tx: Transaction): string {
  const { clientID, redirectURI, expiresAt, authenticatedAfter, appState, ...fields } = tx;
  return JSON.stringify({
    ...fields,
    client_id: clientID,
    redirect_uri: redirectURI,
    expires_at: expiresAt,
    authenticated_after: authenticatedAfter,
    app_state: appState,
  });
}

/** 将存储字段还原为 SDK 属性，兼容升级前发起的登录 */
function decodeTransaction(value: object): Transaction {
  if (!("client_id" in value)) return value as Transaction;
  const { client_id, redirect_uri, expires_at, authenticated_after, app_state, ...fields } =
    value as Record<string, unknown>;
  return {
    ...fields,
    clientID: client_id,
    redirectURI: redirect_uri,
    expiresAt: expires_at,
    authenticatedAfter: authenticated_after,
    appState: app_state,
  } as Transaction;
}

/** 验证存储中的事务的不透明值和可选的登录字段 */
function wellFormed(tx: Transaction): boolean {
  const opaque = /^[A-Za-z0-9_-]{43}$/;
  return (
    opaque.test(tx.state) &&
    opaque.test(tx.verifier) &&
    opaque.test(tx.nonce) &&
    (tx.authenticatedAfter === undefined || Number.isSafeInteger(tx.authenticatedAfter)) &&
    (tx.appState === undefined || (typeof tx.appState === "string" && tx.appState.length <= 4096))
  );
}

/** 创建并验证有界的一次性协议事务 */
export class TransactionManager {
  private readonly store: TransactionStore;
  /** 选择配置签发方的事务存储 */
  constructor(private readonly runtime: IssuerRuntime) {
    this.store = runtime.config.transactions ?? new MemoryTransactions(runtime.clock);
  }
  /** 生成加密随机值 */
  private async random(): Promise<string> {
    let bytes: Uint8Array;
    try {
      bytes = await this.runtime.config.crypto.randomBytes(32);
    } catch (cause) {
      throw new SdkError(ErrSecureRandomUnavailable, { operation: "transaction.create" }, cause);
    }
    if (!(bytes instanceof Uint8Array) || bytes.length !== 32)
      throw new SdkError(ErrSecureRandomUnavailable, {
        operation: "transaction.create",
      });
    return base64url(bytes);
  }
  /** 创建有界协议事务 */
  async create(
    purpose: Transaction["purpose"],
    redirectURI = this.runtime.redirectURI,
  ): Promise<Transaction> {
    return {
      purpose,
      issuer: this.runtime.issuer,
      clientID: this.runtime.config.clientID,
      redirectURI,
      verifier: await this.random(),
      nonce: await this.random(),
      state: await this.random(),
      expiresAt: this.runtime.clock() + 600000,
    };
  }
  /** 存储协议事务直至其绝对到期 */
  async save(tx: Transaction): Promise<void> {
    const key = tx.purpose + ":" + tx.state;
    await this.access("transaction.put", () =>
      this.store.put(key, encodeTransaction(tx), tx.expiresAt),
    );
  }
  /** 通过 SDK 的边界错误读取存储的事务数据 */
  read(key: string): Promise<string | undefined> {
    return this.access("transaction.read", () => this.store.read(key));
  }
  /** 通过 SDK 错误边界消耗存储的事务数据 */
  consume(key: string): Promise<string | undefined> {
    return this.access("transaction.consume", () => this.store.consume(key));
  }
  /** 保留机密失败信息，并将其他存储异常与其操作一起处理 */
  private async access<T>(operation: string, step: () => Promise<T>): Promise<T> {
    try {
      return await step();
    } catch (cause) {
      if (errorAs(cause, SdkError)) throw cause;
      throw new SdkError(ErrTransactionStorageUnavailable, { operation }, cause);
    }
  }
  /** 验证存储的协议事务，用于指定的操作 */
  check(
    raw: string | undefined,
    purpose: Transaction["purpose"],
    operation: string,
    allowExpired = false,
  ): Transaction {
    if (!raw) throw new SdkError(ErrTransactionMissing, { operation });
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch (cause) {
      throw new SdkError(ErrTransactionInvalid, { operation }, cause);
    }

    if (!value || typeof value !== "object")
      throw new SdkError(ErrTransactionInvalid, { operation });

    // 从存储恢复的数据必须仍属于当前客户端和操作，并满足时限与字段要求
    const tx = decodeTransaction(value);
    if (!this.bound(tx, purpose) || !this.live(tx, allowExpired) || !wellFormed(tx))
      throw new SdkError(ErrTransactionInvalid, { operation });
    return tx;
  }
  /** 验证存储事务的目的、签发方和客户端绑定 */
  private bound(tx: Transaction, purpose: Transaction["purpose"]): boolean {
    return (
      tx.purpose === purpose &&
      tx.issuer === this.runtime.issuer &&
      tx.clientID === this.runtime.config.clientID
    );
  }
  /** 检查存储事务的绝对截止日期 */
  private live(tx: Transaction, allowExpired: boolean): boolean {
    const now = this.runtime.clock();
    return (
      Number.isFinite(tx.expiresAt) &&
      (allowExpired || tx.expiresAt > now) &&
      tx.expiresAt <= now + 601000
    );
  }
  /** 创建 S256 凭证质询 */
  async challenge(verifier: string): Promise<string> {
    try {
      const digest = await this.runtime.config.crypto.sha256(utf8(verifier));
      if (digest.length !== 32)
        throw new SdkError(ErrCryptoError, { operation: "proof.challenge" });
      return base64url(digest);
    } catch (cause) {
      throw new SdkError(ErrCryptoError, { operation: "proof.challenge" }, cause);
    }
  }
}

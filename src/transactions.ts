import { ErrTransactionInvalid, ErrTransactionLimit, SdkError } from "./errors.js";

/** 存储有界身份验证事务，直到它们的 Unix 毫秒级截止时间 */
export interface TransactionStore {
  /** 存储一个具有绝对有效期的身份验证事务 */
  put(key: string, value: string, expiresAt: number): Promise<void>;
  /** 读取未过期的身份验证事务 */
  read(key: string): Promise<string | undefined>;
  /** 原子地删除并返回未过期的认证事务 */
  consume(key: string): Promise<string | undefined>;
}

/** 处理一个不透明的事务及其存储期限 */
export type TransactionEntry = {
  value: string;
  expiresAt: number;
};

/** 验证事务值及其未来的存储截止日期 */
export function transactionEntry(value: string, expiresAt: number, now: number): TransactionEntry {
  if (typeof value !== "string" || !Number.isFinite(expiresAt) || expiresAt <= now)
    throw new SdkError(ErrTransactionInvalid, { operation: "transaction.put" });
  return { value, expiresAt };
}

/** 解码未过期的浏览器事务信封 */
export function storedTransaction(raw: string | null, now: number): TransactionEntry | undefined {
  if (raw === null) return undefined;
  try {
    const entry: unknown = JSON.parse(raw);

    // 浏览器存储中的事务必须同时含有正文和到期时间，再按当前时钟判断能否恢复
    if (
      !entry ||
      typeof entry !== "object" ||
      !("value" in entry) ||
      typeof entry.value !== "string"
    )
      return undefined;
    const expiresAt =
      "expires_at" in entry ? entry.expires_at : "expiresAt" in entry ? entry.expiresAt : undefined;
    if (typeof expiresAt !== "number") return undefined;
    return transactionEntry(entry.value, expiresAt, now);
  } catch {
    return undefined;
  }
}

/** 将有界一次性身份验证事务存储在内存中 */
export class MemoryTransactions implements TransactionStore {
  private items = new Map<string, TransactionEntry>();

  /** 设置用于过期存储事务的计时器 */
  constructor(private readonly now: () => number = () => Date.now()) {}

  /** 移除存储截止日期已过的事务 */
  private clean(): void {
    const now = this.now();
    for (const [key, entry] of this.items) if (entry.expiresAt <= now) this.items.delete(key);
  }

  /** 在回收过期的条目后，存储一个实时事务 */
  // eslint-disable-next-line @typescript-eslint/require-await -- 承诺 API 还必须拒绝同步平台或存储故障
  async put(key: string, value: string, expiresAt: number): Promise<void> {
    const entry = transactionEntry(value, expiresAt, this.now());
    this.clean();
    if (!this.items.has(key) && this.items.size >= 1000)
      throw new SdkError(ErrTransactionLimit, { operation: "transaction.put" });
    this.items.set(key, entry);
  }

  /** 读取实时事务并删除过期的条目 */
  // eslint-disable-next-line @typescript-eslint/require-await -- 承诺 API 还必须拒绝同步平台或存储故障
  async read(key: string): Promise<string | undefined> {
    this.clean();
    return this.items.get(key)?.value;
  }

  /** 删除并返回一条实时事务记录 */
  // eslint-disable-next-line @typescript-eslint/require-await -- 承诺 API 还必须拒绝同步平台或存储故障
  async consume(key: string): Promise<string | undefined> {
    this.clean();
    const entry = this.items.get(key);
    this.items.delete(key);
    return entry?.value;
  }
}

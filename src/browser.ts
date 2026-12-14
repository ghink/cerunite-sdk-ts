import {
  ErrNetworkError,
  ErrNetworkTimeout,
  ErrTransactionStorageUnavailable,
  ErrTransactionLimit,
  ErrResponseEncodingInvalid,
  ErrWebCryptoUnavailable,
  SdkError,
  errorAs,
} from "./errors.js";
import {
  Client,
  type Config,
  type CryptoAdapter,
  type TransactionStore,
  type Transport,
  type TransportOptions,
} from "./core.js";
import { responseHeaders, transportTimeout } from "./internal/transport-options.js";
import { boundedResponseBytes, jsonResponseLimit } from "./internal/response-body.js";
import { text } from "./internal/values.js";
import { storedTransaction, transactionEntry } from "./transactions.js";

/** 将不同浏览上下文中的工作进行序列化，这些上下文共享事务存储 */
export interface TransactionLocks {
  /** 在持有指定的独占锁时执行一步操作，并返回其结果 */
  request<T>(name: string, step: () => T): Promise<T>;
}

/** 当运行时提供时，适配浏览器锁管理器 */
function browserLocks(): TransactionLocks | undefined {
  const locks = (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks;
  if (!locks) return undefined;
  return {
    /** 在独占的整个来源范围内执行步骤 */
    request<T>(name: string, step: () => T): Promise<T> {
      return locks.request(name, () => Promise.resolve().then(step)) as Promise<T>;
    },
  };
}

/** 仅在更新可以在不同标签页之间序列化时，才选择在整个源代码中存储 */
function defaultStorage(locks: TransactionLocks | undefined): Storage {
  if (locks) {
    try {
      const storage = (globalThis as { localStorage?: Storage }).localStorage;
      if (storage) return storage;
    } catch {
      // 当全局存储访问被拒绝时，继续使用标签页存储
    }
  }
  const context = { operation: "transaction.storage" };
  try {
    const storage = (globalThis as { sessionStorage?: Storage }).sessionStorage;
    if (storage) return storage;
  } catch (cause) {
    throw new SdkError(ErrTransactionStorageUnavailable, context, cause);
  }
  throw new SdkError(ErrTransactionStorageUnavailable, context);
}

/** 存储短暂的浏览器身份验证事务 */
export class BrowserTransactions implements TransactionStore {
  private readonly storage: Storage;
  private readonly locks: TransactionLocks | undefined;
  /** 设置存储、命名空间、有效期和跨表锁定管理器 */
  constructor(
    storage?: Storage,
    private prefix = "cerunite.tx.",
    private readonly now: () => number = () => Date.now(),
    locks: TransactionLocks | undefined = browserLocks(),
  ) {
    if (storage != null && !locks)
      throw new SdkError(ErrTransactionStorageUnavailable, {
        operation: "transaction.storage",
      });
    this.locks = locks;
    this.storage = storage ?? defaultStorage(locks);
  }
  /** 删除过期的条目，并统计该命名空间中的活跃事务 */
  private clean(): number {
    let count = 0;
    const now = this.now();
    for (let index = this.storage.length - 1; index >= 0; index--) {
      const key = this.storage.key(index);
      if (!key?.startsWith(this.prefix)) continue;
      if (!storedTransaction(this.storage.getItem(key), now)) this.storage.removeItem(key);
      else count++;
    }
    return count;
  }
  /** 在交叉表锁可用时执行存储步骤 */
  private async exclusive<T>(step: () => T): Promise<T> {
    if (!this.locks) return step();
    return this.locks.request(this.prefix + "lock", step);
  }
  /** 删除一个条目，并且仅在该条目仍然有效时返回它 */
  private take(key: string): string | undefined {
    const value = this.storage.getItem(this.prefix + key);
    this.storage.removeItem(this.prefix + key);
    return storedTransaction(value, this.now())?.value;
  }
  /** 在回收过期的条目后，存储一个实时事务 */
  async put(key: string, value: string, expiresAt: number): Promise<void> {
    try {
      // 清理过期事务、检查容量和写入新记录共用同一把锁，避免多个标签页争用最后一个名额
      await this.exclusive(() => {
        const entry = transactionEntry(value, expiresAt, this.now());
        const count = this.clean();
        if (count >= 1000 && this.storage.getItem(this.prefix + key) === null)
          throw new SdkError(ErrTransactionLimit, {
            operation: "transaction.put",
          });
        this.storage.setItem(
          this.prefix + key,
          JSON.stringify({ value: entry.value, expires_at: entry.expiresAt }),
        );
      });
    } catch (cause) {
      if (errorAs(cause, SdkError)) throw cause;
      throw new SdkError(ErrTransactionStorageUnavailable, { operation: "transaction.put" }, cause);
    }
  }
  /** 读取实时事务并删除过期的条目 */
  async read(key: string): Promise<string | undefined> {
    try {
      return await this.exclusive(() => {
        this.clean();
        return storedTransaction(this.storage.getItem(this.prefix + key), this.now())?.value;
      });
    } catch (cause) {
      if (errorAs(cause, SdkError)) throw cause;
      throw new SdkError(
        ErrTransactionStorageUnavailable,
        { operation: "transaction.read" },
        cause,
      );
    }
  }
  /** 移除并返回一次跨共享存储的实时事务 */
  async consume(key: string): Promise<string | undefined> {
    try {
      return await this.exclusive(() => {
        this.clean();
        return this.take(key);
      });
    } catch (cause) {
      if (errorAs(cause, SdkError)) throw cause;
      throw new SdkError(
        ErrTransactionStorageUnavailable,
        { operation: "transaction.consume" },
        cause,
      );
    }
  }
}

/** 将 WebCrypto 适配到客户端加密契约中 */
export function webCryptoAdapter(
  crypto: Partial<Crypto> | undefined = (globalThis as { crypto?: Crypto }).crypto,
): CryptoAdapter {
  const subtle = crypto?.subtle;
  const random = crypto?.getRandomValues?.bind(crypto);
  if (!subtle || !random)
    throw new SdkError(ErrWebCryptoUnavailable, {
      operation: "crypto.configure",
    });

  return {
    /** 生成加密安全的随机字节 */
    // eslint-disable-next-line @typescript-eslint/require-await -- 承诺 API 还必须拒绝同步平台或存储故障
    async randomBytes(length) {
      return random(new Uint8Array(length));
    },
    /** 计算 SHA-256 摘要 */
    async sha256(message) {
      return new Uint8Array(await subtle.digest("SHA-256", new Uint8Array(message)));
    },

    /** 验证使用导入的公钥生成的 RS256 签名 */
    async verifyRS256(key, message, signature) {
      const imported = await subtle.importKey(
        "jwk",
        key,
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"],
      );
      return subtle.verify(
        "RSASSA-PKCS1-v1_5",
        imported,
        new Uint8Array(signature),
        new Uint8Array(message),
      );
    },
  };
}

/** 读取有边界的响应体并验证其 UTF-8 编码 */
async function boundedText(response: Response, signal: AbortSignal): Promise<string> {
  const context = { operation: "browser.request" };
  const bytes = await boundedResponseBytes(response, jsonResponseLimit, signal, context);
  try {
    return text(bytes);
  } catch (cause) {
    throw new SdkError(ErrResponseEncodingInvalid, context, cause);
  }
}

/** 将浏览器获取的数据适配到有界传输层协议 */
export function fetchTransport(
  fetcher: typeof fetch = globalThis.fetch,
  options: TransportOptions = {},
): Transport {
  const timeout = transportTimeout(options, "browser.configure");
  return async (request) => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new DOMException("Request timed out", "TimeoutError"));
    }, timeout);

    try {
      const response = await fetcher(request.url, {
        method: request.method,
        headers: request.headers,
        ...(request.body !== undefined && { body: request.body }),
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
        signal: controller.signal,
        cache: "no-store",
      });

      // 仅保留用于重试和缓存失效的响应元数据
      const headers = responseHeaders(
        response.headers.get("retry-after"),
        response.headers.get("cache-control"),
        response.headers.get("age"),
        response.headers.get("date"),
        response.headers.get("expires"),
      );
      const body = await boundedText(response, controller.signal);
      controller.signal.throwIfAborted();

      return { status: response.status, body, headers };
    } catch (cause) {
      if (errorAs(cause, SdkError)) throw cause;
      throw new SdkError(
        controller.signal.aborted ? ErrNetworkTimeout : ErrNetworkError,
        { operation: "browser.request" },
        controller.signal.aborted ? controller.signal.reason : cause,
      );
    } finally {
      clearTimeout(timer);
    }
  };
}
/** 创建带有可选传输层和事务覆盖的浏览器 OIDC 客户端 */
export function browserClient(
  config: Omit<Config, "crypto" | "transport" | "transactions"> & {
    transactions?: TransactionStore;
    transport?: Transport;
  },
): Client {
  return new Client({
    ...config,
    crypto: webCryptoAdapter(),
    transport: config.transport ?? fetchTransport(),
    transactions: config.transactions ?? new BrowserTransactions(undefined, undefined, config.now),
  });
}

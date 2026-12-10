import {
  ErrLogoutStateUnavailable,
  ErrLogoutStorageLimit,
  ErrLogoutStorageUnavailable,
  ErrRefreshAlreadyUsed,
  ErrRefreshUncertain,
  ErrSessionChanged,
  ErrSessionLoggedOut,
  ErrSessionMissing,
  ErrSessionTokensUnverified,
  SdkError,
  errorAs,
} from "./errors.js";
import { Client, RequestError, TokenVerificationError, type Tokens } from "./core.js";

const storing = { operation: "session.storage" };
// 匹配与有界注销选择器一起使用的 ID 令牌的签发方限制
const maxSessionIDTokenSeconds = 3600;

/** 配置浏览器会话存储、计时以及注销通知 */
export type BrowserSessionOptions = {
  /** 提供整个源区域的存储，用于存储注销选择器 */
  storage?: Storage;
  /** 为目标提供从其他标签页获取存储事件的功能 */
  events?: EventTarget;
  /** 读取用于令牌和注销选择器的截止时间的时钟，单位为毫秒 */
  now?: () => number;
  /** 报告会话通过注销通知或本地清理结束 */
  onLogout?: (reason: "frontchannel" | "local") => void;
};

/** 协调浏览器会话和注销状态 */
export class BrowserSessions {
  private readonly storage: Storage;
  private readonly events: EventTarget;
  private readonly prefix: string;
  private readonly now: () => number;
  private currentTokens: Tokens | undefined;
  #pendingRegistration: Tokens | undefined;
  #pendingVerification: { original: Tokens; error: TokenVerificationError } | undefined;
  #refreshing: { original: Tokens; result: Promise<Tokens> } | undefined;
  private renewal: ReturnType<typeof setInterval> | undefined;
  private readonly tolerance: number;
  private ended = new Map<string, number>();
  private failed = false;
  private closed = false;
  private readonly lifetime = 2 * 60 * 60 * 1000;
  /** 将注销操作与某个客户端及其浏览器存储关联起来 */
  constructor(
    private client: Client,
    private options: BrowserSessionOptions = {},
  ) {
    const context = { operation: "session.open" };
    try {
      const platform = globalThis as {
        localStorage?: Storage;
        window?: Window;
      };
      const storage = options.storage ?? platform.localStorage;
      const events = options.events ?? platform.window;
      if (!storage || !events) throw new SdkError(ErrLogoutStorageUnavailable, context);
      this.storage = storage;
      this.events = events;
    } catch (cause) {
      throw new SdkError(ErrLogoutStorageUnavailable, context, cause);
    }

    this.now = options.now ?? (() => Date.now());

    // 用发行方和客户端标识划分退出通知的存储空间，隔离同一浏览器中的不同应用
    const scope = client.sessionContext;
    this.tolerance = scope.clockToleranceSeconds;
    this.prefix =
      "cerunite.logout." + encodeURIComponent(JSON.stringify([scope.issuer, scope.clientID])) + ".";
    this.events.addEventListener("storage", this.onStorage);
  }
  /** 在注销功能仍然有效的情况下，返回当前的内存中的令牌 */
  get tokens(): Tokens | undefined {
    return this.#availableTokens(false);
  }
  /** 验证会话标识符的格式 */
  private validSID(sid: unknown): sid is string {
    return (
      typeof sid === "string" &&
      !!sid &&
      sid.length <= 256 &&
      // eslint-disable-next-line no-control-regex -- 该协议明确排除了 ASCII 控制字符
      !/[\u0000-\u0020\u007f]/.test(sid)
    );
  }
  /** 返回记录已结束会话的存储键 */
  private key(sid: string): string {
    return this.prefix + "e." + encodeURIComponent(sid);
  }
  /** 返回该应用已接受的会话的存储键 */
  private knownKey(sid: string): string {
    return this.prefix + "a." + encodeURIComponent(sid);
  }
  /** 返回一个仍在其有效期内的存储选择器截止日期 */
  private expiration(raw: string | null): number {
    const until = raw === null ? 0 : Number(raw);
    return Number.isFinite(until) &&
      until > this.now() &&
      until <= this.now() + this.lifetime + 60000
      ? until
      : 0;
  }
  /** 删除过期的选择器，并统计该作用域中仍然有效的选择器数量 */
  private clean(): number {
    const now = this.now();
    for (const [sid, until] of this.ended) if (until <= now) this.ended.delete(sid);
    if (this.storage.length > 10000) throw new SdkError(ErrLogoutStorageLimit, storing);

    let count = 0;
    for (let i = this.storage.length - 1; i >= 0; i--) {
      const key = this.storage.key(i);
      if (!key?.startsWith(this.prefix)) continue;
      if (!this.expiration(this.storage.getItem(key))) this.storage.removeItem(key);
      else count++;
    }
    return count;
  }
  /** 在有限内存中，在截止日期前记住已结束的会话 */
  private remember(sid: string, until: number) {
    if (!this.ended.has(sid) && this.ended.size >= 1000)
      throw new SdkError(ErrLogoutStorageLimit, storing);
    this.ended.set(sid, Math.max(this.ended.get(sid) ?? 0, until));
  }
  /** 当当前会话与已注销的选择器匹配时，终止当前会话 */
  private apply(sid: string) {
    if (this.currentTokens?.claims.sid === sid) {
      this.forgetVerification();
      this.currentTokens = undefined;
      this.stopRenewal();
      this.options.onLogout?.("frontchannel");
    }
  }
  /** 应用由另一个标签页编写的注销选择器 */
  private onStorage = (event: Event) => {
    if (this.closed) return;
    const e = event as StorageEvent;
    if (e.storageArea !== this.storage || !e.key?.startsWith(this.prefix + "e.")) return;

    let sid: string | undefined;
    try {
      // 从属于当前存储空间的事件中取出会话标识，并读取仍有效的退出记录
      sid = decodeURIComponent(e.key.slice(this.prefix.length + 2));
      if (!this.validSID(sid)) return;
      const until = this.expiration(this.storage.getItem(e.key));
      if (!until) return;
      this.remember(sid, until);
    } catch {
      this.#loseCoordination(sid);
      return;
    }
    this.apply(sid);
  };
  /** 接受该客户端经过验证的确切结果作为当前会话 */
  accept(tokens: Tokens): Tokens {
    if (this.#pendingRegistration)
      throw new SdkError(ErrLogoutStateUnavailable, {
        operation: "session.accept",
      });
    return this.#hold(tokens, false);
  }

  /** 注册已验证的会话，或在刷新后继续其已建立的身份 */
  #hold(tokens: Tokens, continuing: boolean, rotating = false): Tokens {
    const context = { operation: "session.accept" };
    if (this.closed || this.failed) throw new SdkError(ErrLogoutStateUnavailable, context);
    if (
      !this.client.isVerifiedTokenSet(tokens) ||
      !this.validSID(tokens.claims.sid) ||
      (!continuing && tokens.claims.exp <= this.now() / 1000 - this.tolerance) ||
      tokens.claims.exp - tokens.claims.iat > maxSessionIDTokenSeconds
    )
      throw new SdkError(ErrSessionTokensUnverified, context);

    if (!rotating && this.currentTokens?.claims.sid === tokens.claims.sid)
      this.#checkRegistration(this.currentTokens, context.operation);
    let ended: boolean;

    // 将已验证的会话标识登记到退出协调机制，再决定是否保留令牌
    try {
      ended = this.registerSession(tokens.claims.sid);
    } catch (cause) {
      if (rotating && this.currentTokens) this.#suspendRegistration(this.currentTokens, tokens);
      else this.#loseCoordination();
      throw new SdkError(ErrLogoutStateUnavailable, context, cause);
    }
    if (ended) throw new SdkError(ErrSessionLoggedOut, context);

    this.forgetVerification();
    this.currentTokens = tokens;
    this.keepKnown();
    return tokens;
  }
  /** 开始对持有的会话的已知会话选择器进行周期性更新 */
  private keepKnown(): void {
    if (this.renewal) return;
    this.renewal = setInterval(() => {
      this.renewKnown();
    }, this.lifetime / 4);
    const timer = this.renewal as { unref?: () => void };
    timer.unref?.();
  }
  /** 在没有会话时停止选择器更新 */
  private stopRenewal(): void {
    if (this.renewal) clearInterval(this.renewal);
    this.renewal = undefined;
  }
  /** 更新已保持会话的注销覆盖 */
  private renewKnown(): void {
    this.#availableTokens(true);
  }
  /** 在暴露或续订持有的令牌之前，检查注销覆盖情况 */
  #availableTokens(renew: boolean): Tokens | undefined {
    const original = this.currentTokens;
    if (!original || this.failed || this.#pendingRegistration) return;
    try {
      this.#checkRegistration(original, renew ? "session.renew" : "session.tokens", renew);
      return original;
    } catch {
      return;
    }
  }
  /** 检查会话的本地和共享注销记录 */
  #hasEnded(sid: string): boolean {
    return (
      (this.ended.get(sid) ?? 0) > this.now() ||
      !!this.expiration(this.storage.getItem(this.key(sid)))
    );
  }
  /** 记录已知的会话选择器，并报告会话是否已结束 */
  private registerSession(sid: string): boolean {
    const count = this.clean();
    if (this.#hasEnded(sid)) return true;

    const key = this.knownKey(sid);
    if (count >= 1000 && this.storage.getItem(key) === null)
      throw new SdkError(ErrLogoutStorageLimit, storing);
    this.storage.setItem(key, String(this.now() + this.lifetime));
    return false;
  }
  /** 为已验证的账号旋转令牌，同时共享正在进行的刷新操作 */
  refresh(): Promise<Tokens> {
    if (this.failed)
      return Promise.reject(
        new SdkError(ErrLogoutStateUnavailable, {
          operation: "session.refresh",
        }),
      );
    const original = this.currentTokens;
    if (!original)
      return Promise.reject(new SdkError(ErrSessionMissing, { operation: "session.refresh" }));
    if (this.#refreshing?.original === original) return this.#refreshing.result;

    // 同一组令牌共享一次刷新，旧请求结束时只清除它自己登记的任务
    const result = this.rotate(original).finally(() => {
      if (this.#refreshing?.original === original) this.#refreshing = undefined;
    });
    this.#refreshing = { original, result };
    return result;
  }
  /** 旋转持有的令牌一次，并在凭据丢失时结束会话 */
  private async rotate(original: Tokens): Promise<Tokens> {
    try {
      const adopted = this.#resumeRegistration(original);
      if (adopted) return adopted;

      // 轮换后若只差验证，继续验证上次已返回的令牌，以免再次使用已轮换的刷新令牌
      const pending = this.#pendingVerification;
      const result =
        pending?.original === original
          ? await pending.error.retry()
          : await this.client.refresh(original);

      if (this.#pendingVerification?.original === original) this.#pendingVerification = undefined;
      return this.#adoptRefresh(original, result);
    } catch (error) {
      this.retainVerification(original, error);
      if (this.currentTokens === original && this.credentialLost(error)) this.clear();
      throw error;
    }
  }
  /** 恢复被暂停的选择器覆盖，并返回所有等待本地采用的轮换成员 */
  #resumeRegistration(original: Tokens, operation = "session.refresh"): Tokens | undefined {
    const registration = this.#pendingRegistration;
    this.#checkRegistration(original, operation, registration === original);
    if (!registration) return;
    if (registration !== original)
      return this.#hold(registration, registration.claims === original.claims, true);
    this.#pendingRegistration = undefined;
    this.keepKnown();
    return undefined;
  }
  /** 采用经过验证的轮换机制，同时保留拥有会话及其注销覆盖功能 */
  #adoptRefresh(original: Tokens, result: Tokens): Tokens {
    const context = { operation: "session.refresh" };
    if (this.currentTokens !== original) throw new SdkError(ErrSessionChanged, context);
    if (this.#pendingRegistration === original && original.claims.sid !== result.claims.sid) {
      this.#loseCoordination();
      throw new SdkError(ErrLogoutStateUnavailable, context);
    }
    this.#checkRegistration(original, context.operation, false, result);
    return this.#hold(result, result.claims === original.claims, true);
  }
  /** 需要持续注销覆盖，并在存储中断期间保留可恢复的工作 */
  #checkRegistration(
    original: Tokens,
    operation: string,
    renew = false,
    recovery = this.#pendingRegistration ?? original,
  ): void {
    const sid = original.claims.sid;
    if (!this.validSID(sid)) throw new SdkError(ErrLogoutStateUnavailable, { operation });
    const context = { operation };
    let ended: boolean;
    let covered: boolean;

    try {
      ended = this.#hasEnded(sid);
      covered = !ended && !!this.expiration(this.storage.getItem(this.knownKey(sid)));
      if (covered && renew)
        this.storage.setItem(this.knownKey(sid), String(this.now() + this.lifetime));
    } catch (cause) {
      this.#suspendRegistration(original, recovery);
      throw new SdkError(ErrLogoutStateUnavailable, context, cause);
    }

    // 已收到退出事件的会话立即清理，登记状态无法确认时停止使用该会话
    if (ended) {
      this.apply(sid);
      throw new SdkError(ErrSessionLoggedOut, context);
    }
    if (!covered) {
      this.#loseCoordination();
      throw new SdkError(ErrLogoutStateUnavailable, context);
    }
  }
  /** 暂停访问并保留同一会话的验证后的替代信息 */
  #suspendRegistration(original: Tokens, recovery: Tokens): void {
    if (original.claims.sid !== recovery.claims.sid) {
      this.#loseCoordination();
      return;
    }
    this.#pendingRegistration = recovery;
    this.stopRenewal();
  }
  /** 在刷新失败后，该客户端无法续订会话 */
  private credentialLost(error: unknown): boolean {
    const rejection = errorAs(error, RequestError);

    // 服务端明确拒绝旧授权或本地已经无法继续使用凭据时，当前会话需要清理
    if (
      rejection &&
      (rejection.status === 400 || rejection.status === 401) &&
      rejection.code === "invalid_grant"
    )
      return true;
    const failure = errorAs(error, SdkError);
    return (
      !!failure &&
      !errorAs(error, TokenVerificationError) &&
      (failure.is(ErrRefreshUncertain) ||
        failure.is(ErrRefreshAlreadyUsed) ||
        failure.is(ErrSessionTokensUnverified) ||
        failure.is(ErrSessionLoggedOut))
    );
  }

  /** 仅保留未改变的拥有浏览器会话的会话恢复功能 */
  private retainVerification(original: Tokens, error: unknown): void {
    const pending = errorAs(error, TokenVerificationError);
    if (!pending) return;
    if (this.currentTokens !== original) {
      pending.forget();
      throw new SdkError(ErrSessionChanged, { operation: "session.refresh" }, error);
    }
    this.#pendingVerification = { original, error: pending };
  }

  /** 当拥有会话发生变化时，丢弃待处理的刷新恢复操作 */
  private forgetVerification(): void {
    this.#pendingRegistration = undefined;
    this.#pendingVerification?.error.forget();
    this.#pendingVerification = undefined;
  }
  /** 检索并验证当前账号信息 */
  async userInfo(): Promise<Record<string, unknown>> {
    const context = { operation: "session.userinfo" };
    if (this.failed) throw new SdkError(ErrLogoutStateUnavailable, context);
    let original = this.currentTokens;
    if (!original) throw new SdkError(ErrSessionMissing, context);
    if (this.#pendingRegistration && this.#pendingRegistration !== original) {
      original = await this.refresh();
      if (this.currentTokens !== original) throw new SdkError(ErrSessionChanged, context);
    } else this.#resumeRegistration(original, context.operation);
    if (original.refreshToken && original.expiresAt <= this.now()) {
      original = await this.refresh();
      if (this.currentTokens !== original) throw new SdkError(ErrSessionChanged, context);
    }

    try {
      const result = await this.client.userInfo(original);

      // 读取资料期间若会话已被替换，丢弃旧会话的响应
      if (this.currentTokens !== original) throw new SdkError(ErrSessionChanged, context);
      if (this.#pendingRegistration) throw new SdkError(ErrLogoutStateUnavailable, context);
      this.#checkRegistration(original, context.operation);
      return result;
    } catch (error) {
      const rejection = errorAs(error, RequestError);
      const unauthorised =
        rejection?.status === 401 ||
        (rejection?.status === 400 && rejection.code === "invalid_token");
      if (this.currentTokens === original && unauthorised) this.clear();
      throw error;
    }
  }
  /** 应用由配置接收页面接收到的无符号注销通知 */
  handleFrontchannel(url: string): boolean {
    const context = { operation: "session.logout" };
    if (this.closed) throw new SdkError(ErrLogoutStateUnavailable, context);
    const { sid } = this.client.frontchannelLogoutRequest(url);

    try {
      if (!this.recordLogout(sid)) return false;
    } catch (cause) {
      // 当选择器无法保持时，结束匹配的会话并拒绝后续的令牌
      this.#loseCoordination(sid);
      throw new SdkError(ErrLogoutStateUnavailable, context, cause);
    }
    this.apply(sid);
    return true;
  }
  /** 在注销后结束本地会话，当注销通知无法再被记录时 */
  #loseCoordination(sid?: string): void {
    this.failed = true;
    if (sid) this.apply(sid);
    this.clear();
  }
  /** 存储该应用已接受的会话的注销选择器 */
  private recordLogout(sid: string): boolean {
    const count = this.clean();
    const key = this.key(sid),
      known = this.knownKey(sid);

    // 忽略未签名的对会话的请求，因为该应用从未接受过此类请求
    if (
      this.currentTokens?.claims.sid !== sid &&
      !this.expiration(this.storage.getItem(known)) &&
      !this.expiration(this.storage.getItem(key))
    )
      return false;

    const until = Math.max(this.expiration(this.storage.getItem(key)), this.now() + this.lifetime);
    this.remember(sid, until);
    if (count >= 1000 && this.storage.getItem(key) === null && this.storage.getItem(known) === null)
      throw new SdkError(ErrLogoutStorageLimit, storing);
    this.storage.setItem(key, String(until));
    this.storage.removeItem(known);
    return true;
  }
  /** 在签发方处清除内存中的会话，无需登出 */
  clear(): void {
    const hadTokens = !!this.currentTokens;
    this.forgetVerification();
    this.currentTokens = undefined;
    this.stopRenewal();
    if (hadTokens) this.options.onLogout?.("local");
  }
  /** 停止注销协调并丢弃内存中的会话 */
  close(): void {
    this.closed = true;
    this.forgetVerification();
    this.stopRenewal();
    this.events.removeEventListener("storage", this.onStorage);
    this.currentTokens = undefined;
    this.ended.clear();
  }
}

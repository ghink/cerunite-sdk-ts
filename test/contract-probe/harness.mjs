import { createHmac } from "node:crypto";
import { CeruniteAPI, ApiError } from "../../dist/api.js";
import {
  recordedOperations,
  responseCollections,
  responseMismatches,
} from "../helpers/response-shape.mjs";

const browserOrigin = "http://localhost:3000";
const codePeriod = 30000;

/** 解码无填充的 Base32 密钥 */
function base32(secret) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const character of secret.replace(/=+$/, "").toUpperCase())
    bits += alphabet.indexOf(character).toString(2).padStart(5, "0");
  const bytes = bits.match(/.{8}/g) ?? [];
  return Buffer.from(bytes.map((byte) => Number.parseInt(byte, 2)));
}

/** 计算认证应用程序在某一时间段内为某个密钥显示的基于时间的代码 */
function periodCode(secret, period) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(period));
  const digest = createHmac("sha1", base32(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 15;
  const value = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(value % 1000000).padStart(6, "0");
}

/** 在代码周期的最后时刻等待，在此期间，代码将在前往实例的过程中过期 */
async function steadyPeriod() {
  const remaining = codePeriod - (Date.now() % codePeriod);
  if (remaining < 2000) await new Promise((resolve) => setTimeout(resolve, remaining + 50));
}

/** 显示一个认证应用程序的编码，每个编码对应一个不同的时间段 */
export class TimeCodes {
  /** 从秘密开始进行注册 */
  constructor(secret) {
    this.secret = secret;
    this.period = 0;
  }

  /** 返回当前实例正在接受但尚未从该应用程序中看到的代码 */
  async next() {
    await steadyPeriod();
    const current = Math.floor(Date.now() / codePeriod);
    this.period = Math.max(this.period + 1, current - 1);
    return periodCode(this.secret, this.period);
  }
}

/** 保存一个浏览器的 Cookie 和请求令牌 */
export class Browser {
  /** 从已生成的会话的 Cookie 和请求令牌中启动浏览器，并报告每个接收到的 JSON 体内容 */
  constructor(fixture, seeded, received) {
    this.fixture = fixture;
    this.received = received;
    this.cookies = new Map();
    this.csrf = { account: seeded.account_csrf, admin: seeded.admin_csrf };

    for (const pair of (seeded.cookies ?? "").split("; ").filter(Boolean)) {
      const [name, value] = pair.split("=");
      this.cookies.set(name, value);
    }
  }

  /** 使用存储的 Cookie 发送请求，并存储响应的 Cookie */
  async send(url, options = {}) {
    const cookie = [...this.cookies].map((pair) => pair.join("=")).join("; ");
    const headers = {
      ...options.headers,
      Origin: browserOrigin,
      Cookie: cookie,
    };
    const response = await fetch(url, { ...options, headers });
    const type = response.headers.get("content-type") ?? "";
    if (type.includes("application/json")) this.received(await response.clone().text());

    for (const line of response.headers.getSetCookie()) {
      const [name, value] = line.split(";")[0].split("=");
      if (value) this.cookies.set(name, value);
      else this.cookies.delete(name);
    }

    return response;
  }

  /** 创建一个 SDK 客户端，该客户端使用此浏览器，针对一个受众或每个路径对应的受众 */
  api(audience) {
    return new CeruniteAPI({
      baseURL: this.fixture.origin,
      allowLocalHTTP: true,
      audience,
      /** 提供该会话的操作请求令牌 */
      csrfToken: (scope) => this.csrf[scope],
      /** 设置浏览器的界面语言 */
      language: () => "en-GB",
      /** 使用当前浏览器的 Cookie 发送每个请求 */
      fetch: (url, options) => this.send(url, options),
    });
  }
}

/** 记录每个操作所回答的内容以及它与其契约的不同之处 */
export class Probe {
  /** 开始对描述的测试数据实例进行验证 */
  constructor(fixture) {
    this.fixture = fixture;
    this.returned = new Set();
    this.binary = new Set();
    this.recorded = [];
    this.collections = new Map();
    this.refused = {};
    this.problems = [];
    this.latest = "";
  }

  /** 在实例上打开一个浏览器，使用预加载的会话登录，或者注销 */
  browser(seeded = {}) {
    return new Browser(this.fixture, seeded, (body) => {
      this.latest = body;
    });
  }

  /** 保持响应体按照其格式进行排列，其他 SDK 会依次对其进行解码 */
  keep(operation, value) {
    this.returned.add(operation);
    if (value instanceof Blob) this.binary.add(operation);
    else this.recorded.push({ operation, body: this.latest });

    for (const collection of responseCollections(operation, value)) {
      const filled = this.collections.get(collection.path) || collection.filled;
      this.collections.set(collection.path, filled);
    }
  }

  /** 列出了那些未被响应填充的结构集合，因此这些集合的条目从未被检查过 */
  unfilled() {
    const paths = [...this.collections].filter(([, filled]) => !filled);
    return paths.map(([path]) => path).sort();
  }

  /** 调用一个应该成功操作的，并将其响应与声明的形式进行比对检查 */
  async returns(api, operation, input) {
    try {
      this.latest = "";
      const value = await api.call(operation, input);
      const found = responseMismatches(operation, value);
      this.problems.push(...found);
      if (!found.length) this.keep(operation, value);
      return value;
    } catch (failure) {
      this.problems.push(`${operation}: ${describe(failure)}`);
      return undefined;
    }
  }

  /** 调用一个操作，该操作的成功需要探针之外的仪式，并检查其拒绝的稳定代码 */
  async refuses(api, operation, key, input, { recordsCoverage = true } = {}) {
    try {
      await api.call(operation, input);
      this.problems.push(`${operation}: succeeded where ${key} was expected`);
    } catch (failure) {
      const stable = failure instanceof ApiError && failure.errorCode === key;
      if (!stable) this.problems.push(`${operation}: ${describe(failure)}, expected ${key}`);
      else if (recordsCoverage) this.refused[operation] = key;
    }
  }

  /** 读取上次实例发送的验证码，报告一个从未到达的验证码 */
  async deliveredCode(purpose) {
    const response = await fetch(this.fixture.origin + "/fixture/code");
    if (response.ok) return (await response.json()).code;
    this.problems.push(`${purpose}: no verification code was delivered`);
    return "";
  }

  /** 读取包含文本的下一个电子邮件，报告从未到达的消息 */
  async deliveredMail(purpose, containing) {
    const query = new URLSearchParams({ containing });
    const response = await fetch(`${this.fixture.origin}/fixture/mail?${query}`);
    if (response.ok) return (await response.json()).message;
    this.problems.push(`${purpose}: no message was delivered`);
    return "";
  }

  /** 执行一轮事件传递，由调度器在已部署的实例上运行 */
  async processDeliveries() {
    await fetch(this.fixture.origin + "/fixture/deliveries");
  }

  /** 结束联系人的重新发送间隔，用户需要等待这个间隔结束 */
  async endResendInterval(identifier) {
    const query = new URLSearchParams({ identifier });
    await fetch(`${this.fixture.origin}/fixture/cooldown?${query}`);
  }

  /** 总结结果，并列出所有从未被调用的操作 */
  report() {
    const operations = recordedOperations();
    const problems = [...this.problems];

    for (const operation of operations) {
      const both = this.returned.has(operation) && operation in this.refused;
      if (both) problems.push(`${operation}: both returned and refused`);
      const called = this.returned.has(operation) || operation in this.refused;
      const reported = problems.some((entry) => /^[A-Za-z]+/.exec(entry)?.[0] === operation);
      if (!called && !reported) problems.push(`${operation}: never called`);
    }

    return {
      success: problems.length === 0,
      operations: operations.length,
      returned: this.returned.size,
      binary: [...this.binary],
      recorded: this.recorded,
      unfilled: this.unfilled(),
      refused: this.refused,
      problems,
    };
  }
}

/** 描述失败的状态和稳定代码，不包括错误信息 */
function describe(failure) {
  if (failure instanceof ApiError)
    return `failed with ${failure.status} ${failure.errorCode || "without a code"}`;
  return `threw ${failure?.name ?? "a value"}: ${failure?.message ?? ""}`.trim();
}

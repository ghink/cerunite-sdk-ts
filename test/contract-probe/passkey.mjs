import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";

const origin = "http://localhost:3000";
const relyingParty = "localhost";

/** 将字节或文本编码为无填充的 URL 安全格式，这是 WebAuthn 消息所使用的格式 */
function encoded(value) {
  return Buffer.from(value).toString("base64url");
}

/** 从 CBOR 项目的主体类型中编码其头部，长度或值不超过 65536 */
function head(major, value) {
  if (value < 24) return Buffer.from([(major << 5) | value]);
  if (value < 256) return Buffer.from([(major << 5) | 24, value]);
  return Buffer.from([(major << 5) | 25, value >> 8, value & 255]);
}

/** 将整数、字节、文本和映射数据编码为 CBOR 格式，保持映射条目的顺序 */
function cbor(value) {
  if (typeof value === "number") return value < 0 ? head(1, -1 - value) : head(0, value);
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);

  if (typeof value === "string") {
    const text = Buffer.from(value);
    return Buffer.concat([head(3, text.length), text]);
  }

  const entries = value instanceof Map ? [...value] : Object.entries(value);
  const items = entries.flatMap(([key, item]) => [cbor(key), cbor(item)]);
  return Buffer.concat([head(5, entries.length), ...items]);
}

/** 将客户端数据编码为浏览器为仪式报告的数据 */
function clientData(type, challenge) {
  return encoded(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
}

/** 持有一个通行密钥，并使用它进行认证仪式，作为浏览器背后的平台认证器 */
export class Passkey {
  /** 创建尚未注册的通行密钥的标识符和密钥对 */
  constructor() {
    this.id = randomBytes(16);
    this.keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
    this.account = "";
  }

  /** 构建已验证用户的认证器数据，在获得凭据后，再提供相应的凭据 */
  data(attested) {
    const party = createHash("sha256").update(relyingParty).digest();
    const flags = Buffer.from([attested ? 0x45 : 0x05]);
    return Buffer.concat([party, flags, Buffer.alloc(4), attested ?? Buffer.alloc(0)]);
  }

  /** 将通行密钥的公钥编码为 COSE 椭圆曲线密钥 */
  publicKey() {
    const { x, y } = this.keys.publicKey.export({ format: "jwk" });
    const point = [Buffer.from(x, "base64url"), Buffer.from(y, "base64url")];
    return cbor(
      new Map([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, point[0]],
        [-3, point[1]],
      ]),
    );
  }

  /** 根据新凭据的注册选项进行响应，因为在浏览器中创建凭据 */
  register(options) {
    this.account = options?.user?.id ?? "";
    const length = Buffer.from([0, this.id.length]);
    const attested = Buffer.concat([Buffer.alloc(16), length, this.id, this.publicKey()]);
    const attestation = cbor({
      fmt: "none",
      attStmt: {},
      authData: this.data(attested),
    });
    return this.credential({
      clientDataJSON: clientData("webauthn.create", options?.challenge),
      attestationObject: encoded(attestation),
      transports: ["internal"],
    });
  }

  /** 根据签署的断言进行登录，因为在浏览器中读取凭据是可行的选项 */
  assert(options) {
    const client = clientData("webauthn.get", options?.challenge);
    const data = this.data();
    const digest = createHash("sha256").update(Buffer.from(client, "base64url")).digest();
    const signature = sign("sha256", Buffer.concat([data, digest]), this.keys.privateKey);
    return this.credential({
      clientDataJSON: client,
      authenticatorData: encoded(data),
      signature: encoded(signature),
      userHandle: this.account,
    });
  }

  /** 将响应包裹在浏览器报告的公共密钥凭据中 */
  credential(response) {
    const id = encoded(this.id);
    return {
      id,
      rawId: id,
      type: "public-key",
      response,
      clientExtensionResults: {},
      authenticatorAttachment: "platform",
    };
  }
}

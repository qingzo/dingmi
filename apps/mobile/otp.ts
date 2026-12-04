// 手机网页上的 2FA（需求-1.x 第 46 节）：自己算验证码（浏览器自带的 HMAC），认 otpauth:// 链接。
// 和电脑端 otp.rs 一样的规则；扫二维码、Google 验证器的转移账号只在电脑上做

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** 密钥统一成大写、去掉空格 - =；不是 Base32 的回 null */
export function cleanSecret(s: string): string | null {
  const t = s.replace(/[\s\-=]/g, "").toUpperCase();
  return t && [...t].every((c) => B32.includes(c)) ? t : null;
}

export function base32Decode(s: string): Uint8Array | null {
  const t = cleanSecret(s);
  if (!t) return null;
  const out: number[] = [];
  let buf = 0;
  let bits = 0;
  for (const c of t) {
    buf = (buf << 5) | B32.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((buf >> bits) & 0xff);
      buf &= (1 << bits) - 1;
    }
  }
  return new Uint8Array(out);
}

export interface OtpSpec {
  secret: string;
  digits: number;
  period: number;
  /** SHA1 / SHA256 / SHA512 */
  algo: string;
}

/** 某一刻（毫秒）的验证码；密钥坏了回 "" */
export async function totp(o: OtpSpec, ms: number): Promise<string> {
  const key = base32Decode(o.secret);
  if (!key?.length) return "";
  const counter = Math.floor(ms / 1000 / (o.period || 30));
  const msg = new Uint8Array(8);
  new DataView(msg.buffer).setBigUint64(0, BigInt(counter));
  const hash = o.algo === "SHA256" ? "SHA-256" : o.algo === "SHA512" ? "SHA-512" : "SHA-1";
  const k = await crypto.subtle.importKey("raw", key as BufferSource, { name: "HMAC", hash }, false, ["sign"]);
  const h = new Uint8Array(await crypto.subtle.sign("HMAC", k, msg));
  const off = h[h.length - 1] & 0x0f;
  const n = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  const d = o.digits === 8 ? 8 : 6;
  return String(n % 10 ** d).padStart(d, "0");
}

export interface ParsedOtp extends OtpSpec {
  name: string;
  acct: string;
}

/** otpauth://totp/发行方:账号?secret=…&issuer=… ；认不了回一句为什么 */
export function parseOtpauth(s: string): ParsedOtp | string {
  const m = /^otpauth:\/\/([a-z]+)\/([^?]*)\??(.*)$/i.exec(s.trim());
  if (!m) return "不是 otpauth:// 链接";
  if (m[1].toLowerCase() === "hotp") return "这是按次数的验证码，叮咪只支持按时间的";
  if (m[1].toLowerCase() !== "totp") return "认不出这种验证码";
  const dec = (x: string) => {
    try {
      return decodeURIComponent(x.replace(/\+/g, " "));
    } catch {
      return x;
    }
  };
  const label = dec(m[2]);
  const q = new Map<string, string>();
  for (const kv of m[3].split("&")) {
    const i = kv.indexOf("=");
    if (i > 0) q.set(kv.slice(0, i).toLowerCase(), dec(kv.slice(i + 1)).trim());
  }
  const i = label.indexOf(":");
  const acct = (i >= 0 ? label.slice(i + 1) : label).trim();
  const name = q.get("issuer") || (i >= 0 ? label.slice(0, i).trim() : "") || acct;
  const secret = cleanSecret(q.get("secret") ?? "");
  if (!secret || (base32Decode(secret)?.length ?? 0) < 8) return "链接里的密钥不对";
  const algo = (q.get("algorithm") ?? "SHA1").toUpperCase().replace("-", "");
  if (!["SHA1", "SHA256", "SHA512"].includes(algo)) return "算法只认 SHA1、SHA256、SHA512";
  return { name: name || "未命名", acct, secret, digits: q.get("digits") === "8" ? 8 : 6, period: q.get("period") === "60" ? 60 : 30, algo };
}

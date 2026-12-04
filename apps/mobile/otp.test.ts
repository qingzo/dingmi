// 手机网页的 2FA：和电脑端 otp.rs 一样的 RFC 6238 测试数据、一样的链接
import { describe, expect, it } from "vitest";
import { base32Decode, cleanSecret, parseOtpauth, totp } from "./otp";

const b32 = (s: string) => {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of new TextEncoder().encode(s)) bits += c.toString(2).padStart(8, "0");
  return (bits.match(/.{1,5}/g) ?? []).map((x) => A[parseInt(x.padEnd(5, "0"), 2)]).join("");
};

describe("2FA", () => {
  it("RFC 6238 附录 B", async () => {
    const s1 = { secret: b32("12345678901234567890"), digits: 8, period: 30, algo: "SHA1" };
    const s256 = { ...s1, secret: b32("12345678901234567890123456789012"), algo: "SHA256" };
    const s512 = { ...s1, secret: b32("1234567890123456789012345678901234567890123456789012345678901234"), algo: "SHA512" };
    for (const [t, a, b, c] of [
      [59, "94287082", "46119246", "90693936"],
      [1111111109, "07081804", "68084774", "25091201"],
      [20000000000, "65353130", "77737706", "47863826"],
    ] as const) {
      expect(await totp(s1, t * 1000)).toBe(a);
      expect(await totp(s256, t * 1000)).toBe(b);
      expect(await totp(s512, t * 1000)).toBe(c);
    }
    expect(await totp({ ...s1, digits: 6 }, 59000)).toBe("287082");
    expect(await totp({ ...s1, secret: "1" }, 59000)).toBe("");
  });

  it("密钥", () => {
    expect(cleanSecret("jbsw y3dp-ehpk 3pxp==")).toBe("JBSWY3DPEHPK3PXP");
    expect(cleanSecret("JBSW1")).toBeNull();
    expect([...base32Decode("JBSWY3DPEHPK3PXP")!]).toEqual([72, 101, 108, 108, 111, 33, 0xde, 0xad, 0xbe, 0xef]);
  });

  it("otpauth 链接", () => {
    expect(parseOtpauth("otpauth://totp/GitHub:qingzo?secret=JBSWY3DPEHPK3PXP&issuer=GitHub")).toEqual({
      name: "GitHub", acct: "qingzo", secret: "JBSWY3DPEHPK3PXP", digits: 6, period: 30, algo: "SHA1",
    });
    expect(parseOtpauth("otpauth://totp/%E9%98%BF%E9%87%8C:me%40example.com?secret=jbswy3dpehpk3pxp&issuer=%E9%98%BF%E9%87%8C%E4%BA%91&digits=8&period=60&algorithm=sha256")).toMatchObject({
      name: "阿里云", acct: "me@example.com", digits: 8, period: 60, algo: "SHA256",
    });
    expect(parseOtpauth("otpauth://totp/me@x.com?secret=JBSWY3DPEHPK3PXP")).toMatchObject({ name: "me@x.com", acct: "me@x.com" });
    expect(parseOtpauth("otpauth://hotp/x?secret=JBSWY3DPEHPK3PXP")).toContain("按次数");
    expect(typeof parseOtpauth("otpauth://totp/x?secret=1234")).toBe("string");
    expect(typeof parseOtpauth("https://example.com")).toBe("string");
  });
});

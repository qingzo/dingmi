// 2FA（需求-1.x 第 46 节）：电脑端和手机网页共用的显示、排序。验证码电脑上在 Rust 算（otp.rs），手机网页自己算（apps/mobile/otp.ts）
import { esc, tagColor, TAG_COLORS } from "./util";

/** 快捷框里打这几个列出全部 2FA */
export const OTP_KEYS = ["2fa", "otp", "验证码", "yzm"];
export const isOtpKey = (q: string) => OTP_KEYS.includes(q.trim().toLowerCase());

/** 123456 → 123 456，12345678 → 1234 5678（只是看着方便，复制的没有空格） */
export const fmtCode = (c: string) => (c.length === 8 ? `${c.slice(0, 4)} ${c.slice(4)}` : c.length === 6 ? `${c.slice(0, 3)} ${c.slice(3)}` : c);

/** 账号的小方块：名字第一个字，颜色按名字算（不放各家的商标图） */
export function otpTile(name: string, cls = ""): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  const colors = TAG_COLORS.filter((c) => c !== "gray");
  const first = [...name.trim()][0]?.toUpperCase() ?? "?";
  return `<span class="lt${cls ? ` ${cls}` : ""}" style="${tagColor(colors[h % colors.length])}" aria-hidden="true">${esc(first)}</span>`;
}

/** 最后几秒算「快要换了」：验证码和圈变橙色，写出下一个 */
export const OTP_SOON_MS = 5000;

/** 倒计时圈：还剩 leftMs，一圈是 period 秒 */
export function otpRing(leftMs: number, period: number, px = 22): string {
  const r = 9;
  const c = 2 * Math.PI * r;
  const frac = Math.max(0, Math.min(1, leftMs / (period * 1000)));
  return `<svg class="ring${leftMs <= OTP_SOON_MS ? " soon" : ""}" width="${px}" height="${px}" viewBox="0 0 22 22" aria-hidden="true"><circle class="bg" cx="11" cy="11" r="${r}"/><circle class="fg" cx="11" cy="11" r="${r}" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${(c * (1 - frac)).toFixed(2)}"/></svg>`;
}

/** 名字、账号里有没有这几个字（不分大小写） */
export const otpHit = (o: { name: string; acct: string }, q: string) => {
  const s = q.trim().toLowerCase();
  return !!s && (o.name.toLowerCase().includes(s) || o.acct.toLowerCase().includes(s));
};

/** 快捷框、手机上的顺序：置顶的在前，再是最近用过的，最后按手排的顺序 */
export function otpQuickOrder<T extends { pinned: boolean; used_at?: string | null; pos: number }>(list: T[]): T[] {
  return [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.used_at ?? "").localeCompare(a.used_at ?? "") || a.pos - b.pos);
}

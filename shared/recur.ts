// 周期提醒：算下一次该响的时间。和电脑端 src-tauri/src/recur.rs 一样，格式见 docs/方案/同步方案.md 4.2
import { monthDays, toLunar } from "./lunar";

/** 只用到这几个字段；month、nth 是 0.2 加的，旧记录没有 */
export interface RepeatRule {
  kind: string;
  days: number[];
  monthday: number;
  every: number;
  month?: number;
  nth?: number;
  /** monthly 选了好几天：1–31，32 是最后一天（1.0.15 加，需求-1.x 第 47.4 节）；只选一天时空着、用 monthday */
  monthdays?: number[];
}

/** 每月最后一天在 monthdays 里写 32 */
export const LAST_DAY = 32;

export const isRecurring = (r: RepeatRule) => !!r.kind && r.kind !== "none";

export const lastDayOfMonth = (d: Date) => new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
/** 1 = 周一 … 7 = 周日 */
export const weekday = (d: Date) => d.getDay() || 7;
const dateOnly = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const daysBetween = (a: Date, b: Date) => Math.round((dateOnly(b).getTime() - dateOnly(a).getTime()) / 86400000);
const monday = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - weekday(d) + 1);
/** 这天是这个月的第几个周几 */
export const nthOf = (d: Date) => Math.ceil(d.getDate() / 7);

/** base 是这条提醒第一次的日期，没填的字段（几号、几月、第几个）沿用它 */
export function matches(r: RepeatRule, base: Date, d: Date): boolean {
  switch (r.kind) {
    case "daily":
      return true;
    case "weekdays":
      return weekday(d) <= 5;
    case "weekly": {
      if (!(r.days.length ? r.days.includes(weekday(d)) : weekday(d) === weekday(base))) return false;
      // 每几周：从 base 当天或之后第一个对上的那天所在的那一周开始数
      const n = Math.max(1, r.every);
      if (n === 1) return true;
      let anchor = base;
      for (let i = 0; i < 7 && r.days.length && !r.days.includes(weekday(anchor)); i++) anchor = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i + 1);
      const weeks = Math.round(daysBetween(monday(anchor), monday(d)) / 7);
      return ((weeks % n) + n) % n === 0;
    }
    case "monthly": {
      // 选了好几天的：这个月没有的日子挪到月底，同一天只算一次
      const last = lastDayOfMonth(d);
      if (r.monthdays?.length) return r.monthdays.some((x) => x >= 1 && d.getDate() === Math.min(x, last));
      const want = r.monthday || base.getDate();
      return d.getDate() === Math.min(want, last);
    }
    case "interval": {
      const diff = daysBetween(base, d);
      return diff >= 0 && diff % Math.max(1, r.every) === 0;
    }
    case "yearly": {
      const m = r.month || base.getMonth() + 1;
      const md = r.monthday || base.getDate();
      // 2 月 29 号在平年是 28 号
      return d.getMonth() + 1 === m && d.getDate() === Math.min(md, lastDayOfMonth(d));
    }
    case "month_last":
      return d.getDate() === lastDayOfMonth(d);
    case "month_nth": {
      if (weekday(d) !== (r.days[0] || weekday(base))) return false;
      const nth = r.nth || nthOf(base);
      return nth === -1 ? d.getDate() + 7 > lastDayOfMonth(d) : nthOf(d) === nth;
    }
    case "lunar_yearly": {
      const l = toLunar(d);
      // 闰月不算，只在平常那个月提醒
      if (!l || l.leap) return false;
      const b = r.month && r.monthday ? null : toLunar(base);
      const m = r.month || b?.month || 1;
      const md = r.monthday || b?.day || 1;
      // 那个月没有三十就在二十九
      return l.month === m && l.day === Math.min(md, monthDays(l.year, l.month));
    }
    default:
      return false;
  }
}

/** 严格晚于 after 的下一次，沿用 due 的钟点 */
export function nextAfter(r: RepeatRule, due: Date, after: Date): Date | null {
  if (!isRecurring(r)) return null;
  let d = dateOnly(after);
  for (let i = 0; i < 800; i++) {
    const cand = new Date(d.getFullYear(), d.getMonth(), d.getDate(), due.getHours(), due.getMinutes());
    if (cand > after && matches(r, due, d)) return cand;
    d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
  }
  return null;
}

/** 新建或修改周期提醒时，开始时间对齐到第一个符合规则、且不早于现在的时间 */
export function normalize(r: RepeatRule, due: Date, now = new Date()): Date {
  if (!isRecurring(r)) return due;
  const after = due > now ? new Date(due.getTime() - 60000) : now;
  return nextAfter(r, due, after) ?? due;
}

/**
 * 每月选了哪几天，整理好存起来：去重、从小到大，32 是最后一天。
 * 只选一天的写成 monthday（monthdays 空着，和旧版一样）；只选了最后一天的是 month_last；一天都没选回 null
 */
export function monthlyRule(picked: number[]): { kind: "monthly" | "month_last"; monthday: number; monthdays: number[] } | null {
  const ds = [...new Set(picked.filter((x) => Number.isInteger(x) && x >= 1 && x <= LAST_DAY))].sort((a, b) => a - b);
  if (!ds.length) return null;
  if (ds.length === 1 && ds[0] === LAST_DAY) return { kind: "month_last", monthday: 0, monthdays: [] };
  if (ds.length === 1) return { kind: "monthly", monthday: ds[0], monthdays: [] };
  return { kind: "monthly", monthday: Math.min(ds[0], 31), monthdays: ds };
}

/** 选了的几天写成一句话里的那段：「1、5、7 号」「1–10 号、15 号」「15 号、最后一天」。连着三天以上的写成一段 */
export function monthdaysText(days: number[]): string {
  const ds = [...new Set(days)].filter((x) => x >= 1 && x <= 31).sort((a, b) => a - b);
  const toks: string[] = [];
  let range = false;
  for (let i = 0; i < ds.length; ) {
    let j = i;
    while (j + 1 < ds.length && ds[j + 1] === ds[j] + 1) j++;
    if (j - i >= 2) {
      toks.push(`${ds[i]}–${ds[j]}`);
      range = true;
    } else toks.push(...ds.slice(i, j + 1).map(String));
    i = j + 1;
  }
  const nums = toks.length ? (range ? toks.map((x) => `${x} 号`).join("、") : `${toks.join("、")} 号`) : "";
  return [nums, days.includes(LAST_DAY) ? "最后一天" : ""].filter(Boolean).join("、");
}

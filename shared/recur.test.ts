// 每月好几天（需求-1.x 第 47.4 节）：和电脑端 src-tauri/src/recur.rs 的测试对得上
import { describe, expect, it } from "vitest";
import { LAST_DAY, monthdaysText, monthlyRule, nextAfter, type RepeatRule } from "./recur";
import { monthGridSummary, pickedMonthdays } from "./repeat-edit";
import type { Repeat } from "./types";

const dt = (s: string) => {
  const [d, t] = s.split(" ");
  const [y, m, dd] = d.split("-").map(Number);
  const [h, mi] = t.split(":").map(Number);
  return new Date(y, m - 1, dd, h, mi);
};
const fmt = (d: Date | null) => (d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}` : "");
const rule = (monthday: number, monthdays: number[] = [], days: number[] = []): Repeat => ({ kind: "monthly", days, monthday, every: 0, monthdays });
const next = (r: RepeatRule, due: string, after: string) => fmt(nextAfter(r, dt(due), dt(after)));

describe("每月好几天", () => {
  it("1、5、7 号", () => {
    const r = rule(1, [1, 5, 7]);
    expect(next(r, "2026-12-01 09:00", "2026-12-01 10:00")).toBe("2026-12-05 09:00");
    expect(next(r, "2026-12-01 09:00", "2026-12-07 10:00")).toBe("2027-01-01 09:00");
  });

  it("1 号到 10 号天天响", () => {
    const r = rule(1, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(next(r, "2026-12-01 09:00", "2026-12-04 10:00")).toBe("2026-12-05 09:00");
    expect(next(r, "2026-12-01 09:00", "2026-12-10 10:00")).toBe("2027-01-01 09:00");
  });

  it("这个月没有的日子挪到月底，同一天只响一次", () => {
    const r = rule(15, [15, 30, 31, LAST_DAY]);
    expect(next(r, "2027-02-15 09:00", "2027-02-15 10:00")).toBe("2027-02-28 09:00");
    expect(next(r, "2027-02-15 09:00", "2027-02-28 10:00")).toBe("2027-03-15 09:00");
    expect(next(r, "2027-02-15 09:00", "2027-03-15 10:00")).toBe("2027-03-30 09:00");
    expect(next(r, "2027-02-15 09:00", "2027-03-30 10:00")).toBe("2027-03-31 09:00");
  });

  it("以前 AI 给 monthly 填的周几不当成几号", () => {
    expect(next(rule(15, [], [3]), "2026-12-15 09:00", "2026-12-15 10:00")).toBe("2027-01-15 09:00");
  });

  it("整理选了的几天", () => {
    expect(monthlyRule([7, 1, 5, 5])).toEqual({ kind: "monthly", monthday: 1, monthdays: [1, 5, 7] });
    expect(monthlyRule([20])).toEqual({ kind: "monthly", monthday: 20, monthdays: [] });
    expect(monthlyRule([LAST_DAY])).toEqual({ kind: "month_last", monthday: 0, monthdays: [] });
    expect(monthlyRule([LAST_DAY, 15])).toEqual({ kind: "monthly", monthday: 15, monthdays: [15, LAST_DAY] });
    expect(monthlyRule([0, 40])).toBeNull();
  });

  it("写成一句话", () => {
    expect(monthdaysText([1, 5, 7])).toBe("1、5、7 号");
    expect(monthdaysText([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 15])).toBe("1–10 号、15 号");
    expect(monthdaysText([1, 2, 15])).toBe("1、2、15 号");
    expect(monthdaysText([15, LAST_DAY])).toBe("15 号、最后一天");
  });

  it("编辑框：选了哪几天、接下来几次", () => {
    const due = dt("2026-12-01 09:00");
    expect(pickedMonthdays(rule(0), due)).toEqual([1]);
    expect(pickedMonthdays({ ...rule(0), kind: "month_last" }, due)).toEqual([LAST_DAY]);
    expect(pickedMonthdays(rule(1, [1, 5]), due)).toEqual([1, 5]);
    expect(monthGridSummary([1, 2, 3, 15], due, dt("2026-12-04 10:00"))).toBe("每月 1–3 号、15 号 · 接下来：12 月 15 日、1 月 1 日、1 月 2 日");
    expect(monthGridSummary([], due)).toBe("还没选日子，至少选一天");
  });
});

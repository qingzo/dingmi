import { describe, expect, it } from "vitest";
import { newReminder } from "../apps/desktop/ui/lib/api";
import { fireAt, isLate, isPaused, isUndated, NO_DATE, undatedTasks } from "./util";

const task = (id: number) => newReminder({ id, title: "待办" + id, due_at: NO_DATE, created_at: `2026-12-0${id} 09:00:00` });

describe("没定时间的待办", () => {
  it.each([0, 1, 3, 5])("按记录顺序列出 %i 条，不改变原列表", n => {
    const ids = Array.from({ length: n }, (_, i) => i + 1);
    const list = ids.map(task).reverse();
    expect(undatedTasks(list).map(r => r.id)).toEqual(ids);
    expect(list.map(r => r.id)).toEqual([...ids].reverse());
  });

  it("勾选完成、设日期或开始计时后移出，笔记复选框和已删除事项不出现", () => {
    const all = [task(1), task(2), task(3), task(4), task(5)];
    all[0].done = true;
    all[1].due_at = "2026-12-14 09:00";
    all[1].allday = true;
    all[2].started_at = "2026-12-13 13:00:00";
    all[3].deleted_at = "2026-12-13 13:00:00";
    all[4].note_uid = "note";
    all[4].todo = "笔记里的复选框";
    expect(undatedTasks(all)).toEqual([]);
  });
});

describe("周期暂停", () => {
  it("保留原始时间，不算逾期或没定时间，不跟普通推迟混淆", () => {
    const r = task(1);
    r.repeat.kind = "daily";
    r.due_at = "2026-12-10 09:00";
    r.snoozed_until = NO_DATE;
    expect(isPaused(r)).toBe(true);
    expect(fireAt(r)).toBe(NO_DATE);
    expect(isUndated(r)).toBe(false);
    expect(isLate(r, new Date(2026, 11, 14))).toBe(false);
    expect(undatedTasks([r])).toEqual([]);
    r.snoozed_until = "2026-12-13 15:00";
    expect(isPaused(r)).toBe(false);
    expect(isPaused(task(1))).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { NO_DATE } from "@shared/util";
import { emptyRepeat, newReminder, type BatchEntry, type Reminder } from "./api";
import { batchRows, batchSelection, canBatch } from "./batch";

function entry(id: number, fields: Partial<Reminder> = {}, suggested = false): BatchEntry {
  const uid = `item-${id}`;
  const reminder = newReminder({
    id, uid, tag: "work", due_at: "2026-12-29 09:00", repeat: { ...emptyRepeat(), kind: "daily" }, ...fields,
  });
  return { id, uid, ver: `v${id}`, suggested, next_at: "2026-12-30 09:00", reminder };
}

describe("按分类批量暂停和恢复", () => {
  it("排除全部、跨分类的周期筛选和不属于预览范围的记录", () => {
    expect(canBatch(null)).toBe(false);
    expect(batchRows("cycle", [entry(1, { tag: "cycle" })], true)).toEqual([]);
    const entries = [entry(1, { tag: "life" }), entry(2, { done: true }), entry(3, { deleted_at: "2026-12-28" }),
      entry(4, { repeat: emptyRepeat() }), entry(5, { due_at: NO_DATE }), entry(6, { uid: "wrong" }), entry(7, { id: 9 })];
    expect(batchRows("work", entries, true)).toEqual([]);
  });

  it("默认只暂停普通启用项，紧急项手选，原已暂停和正在计时的不能勾选", () => {
    const rows = batchRows("work", [entry(1), entry(2, { urgent: true }), entry(3, { snoozed_until: NO_DATE }),
      entry(4, { started_at: "2026-12-29 08:00:00" })], true);
    expect(rows.map(r => [r.checked, r.disabled])).toEqual([[true, false], [false, false], [false, true], [false, true]]);
    rows.forEach(r => { r.checked = true; });
    expect(batchSelection(rows)).toEqual([{ uid: "item-1", ver: "v1" }, { uid: "item-2", ver: "v2" }]);
  });

  it("恢复只预选本机可信记录，取消和手选后仍带原始版本", () => {
    const paused = { snoozed_until: NO_DATE };
    const rows = batchRows("work", [entry(1, paused), entry(2), entry(3, paused, true)], false);
    expect(rows.map(r => r.entry.uid)).toEqual(["item-3", "item-1"]);
    expect(batchSelection(rows)).toEqual([{ uid: "item-3", ver: "v3", next_at: "2026-12-30 09:00" }]);
    rows[0].checked = false;
    rows[1].checked = true;
    expect(batchSelection(rows)).toEqual([{ uid: "item-1", ver: "v1", next_at: "2026-12-30 09:00" }]);
  });

  it("跨过提醒时间后按新预览确认，保留取消和手动勾选，不扩大恢复范围", () => {
    const paused = { snoozed_until: NO_DATE };
    const today = { ...entry(1, paused, true), next_at: "2026-12-29 09:00" };
    const cancelled = entry(2, paused, true);
    const manual = entry(3, paused);
    const previous = batchRows("work", [today, cancelled, manual, entry(4, paused)], false);
    previous[1].checked = false;
    previous[2].checked = true;
    expect(batchSelection(previous)[0]).toEqual({ uid: "item-1", ver: "v1", next_at: "2026-12-29 09:00" });
    const fresh = batchRows("work", [entry(5, paused, true), cancelled, entry(1, paused, true), entry(4, paused), manual], false, previous);
    expect(batchSelection(fresh)).toEqual([
      { uid: "item-1", ver: "v1", next_at: "2026-12-30 09:00" },
      { uid: "item-3", ver: "v3", next_at: "2026-12-30 09:00" },
    ]);
  });

  it("重新查看时失去批量标记、变更版本或已禁选的提醒均须重新选择", () => {
    const paused = { snoozed_until: NO_DATE };
    const previous = batchRows("work", [1, 2, 3].map(id => entry(id, paused, true)), false);
    const refreshed = batchRows("work", [
      entry(1, paused), { ...entry(2, paused, true), ver: "new" }, { ...entry(3, paused, true), next_at: null },
    ], false, previous);
    expect(batchSelection(refreshed)).toEqual([]);
    expect(batchSelection(batchRows("work", [entry(1, paused, true), entry(3, paused, true)], false, refreshed))).toEqual([]);
  });

  it("暂停页刷新也不勾回已取消或新增的普通提醒", () => {
    const previous = batchRows("work", [entry(1), entry(2, { urgent: true })], true);
    previous[0].checked = false;
    previous[1].checked = true;
    const fresh = batchRows("work", [entry(3), entry(2, { urgent: true }), entry(1)], true, previous);
    expect(batchSelection(fresh)).toEqual([{ uid: "item-2", ver: "v2" }]);
  });

  it("无操作记录时不默认恢复，无法算出下次时间的提醒不参与提交", () => {
    const paused = { snoozed_until: NO_DATE };
    const rows = batchRows("work", [entry(1, paused), { ...entry(2, paused, true), next_at: null }], false);
    expect(batchSelection(rows)).toEqual([]);
    expect(rows.find(row => row.entry.id === 2)?.disabled).toBe(true);
  });
});

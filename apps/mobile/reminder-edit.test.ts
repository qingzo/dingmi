import { describe, expect, it } from "vitest";
import { blankReminder, mergeReminderEdit, NO_DATE } from "./model";

function daily() {
  const r = blankReminder("2026-12-15 09:00");
  r.title = "跑步";
  r.repeat.kind = "daily";
  return r;
}

describe("手机编辑期间电脑修改了提醒", () => {
  it("只写标题时沿用电脑的暂停、设备限制和其他文字", () => {
    const base = daily();
    const latest = { ...base, snoozed_until: NO_DATE, only_on: ["desktop"], detail: "室内" };
    const merged = mergeReminderEdit(base, latest, { ...base, title: "走路" }, false);
    expect(merged).toEqual({ ...latest, title: "走路" });
    expect(base.title).toBe("跑步");
  });

  it("电脑已恢复时不能把暂停和旧日期写回去", () => {
    const base = { ...daily(), snoozed_until: NO_DATE };
    const latest = { ...base, snoozed_until: null, due_at: "2026-12-18 09:00" };
    expect(mergeReminderEdit(base, latest, { ...base, urgent: true }, false)).toEqual({ ...latest, urgent: true });
  });

  it("改钟点保留暂停，改为单次清除暂停标记", () => {
    const base = daily();
    const latest = { ...base, snoozed_until: NO_DATE };
    const edits = { ...base, due_at: "2026-12-16 10:00" };
    const merged = mergeReminderEdit(base, latest, edits, true);
    expect(merged.due_at).toBe(edits.due_at);
    expect(merged.snoozed_until).toBe(NO_DATE);
    edits.repeat = { ...edits.repeat, kind: "none" };
    expect(mergeReminderEdit(base, latest, edits, true).snoozed_until).toBeNull();
  });

  it("旧格式省略的默认值不产生冲突", () => {
    const base = daily();
    const latest = { ...base, repeat: { every: 0, days: [], kind: "daily", monthday: 0, monthdays: [] } };
    expect(() => mergeReminderEdit(base, latest, base, true)).not.toThrow();
  });

  it("同字段冲突或记录被删除时拒绝旧表单", () => {
    const base = daily();
    expect(() => mergeReminderEdit(base, { ...base, title: "散步" }, { ...base, title: "瑜伽" }, false)).toThrow("同一项");
    expect(() => mergeReminderEdit(base, { ...base, due_at: "2026-12-16 11:00" }, base, true)).toThrow("同一项");
    expect(() => mergeReminderEdit(base, undefined, base, false)).toThrow("删除");
    expect(() => mergeReminderEdit(base, { ...base, purged: true }, base, false)).toThrow("删除");
  });
});

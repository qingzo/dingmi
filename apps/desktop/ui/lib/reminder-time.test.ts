import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fmtDT, NO_DATE, parseDT } from "@shared/util";
import { api, emptyRepeat, newReminder } from "./api";
import { parsedReminder } from "./parse";
import { guess, quickSaveAll } from "./quick";
import { changeMode, checkSchedule, noteSchedule, parseSentence, timeFields, type TimeFields } from "./reminder-time";

const now = new Date(2026, 11, 14, 10, 30); // 周一
const fresh = () => timeFields(newReminder({ due_at: NO_DATE }), now);
function checked(f: TimeFields, paused = false) {
  const result = checkSchedule(f, now, paused);
  if ("error" in result) throw new Error(result.error);
  return result;
}
function fromWords(text: string) {
  const hit = parseSentence(text, now, []);
  if ("error" in hit) throw new Error(hit.error);
  return timeFields(parsedReminder(hit.item), now);
}

describe("提醒时间与快捷框、随手记共用规则", () => {
  beforeEach(() => {
    vi.useFakeTimers().setSystemTime(now);
    vi.spyOn(api, "saveReminder").mockImplementation(async r => ({ ...r, id: 42, uid: "demo" }));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each([
    ["明天下午 3 点取快递", "none", "2026-12-15 15:00"],
    ["明天取快递", "date", "2026-12-15 09:00"],
    ["明天提醒我取快递", "none", "2026-12-15 09:00"],
    ["15分钟后喝水", "none", "2026-12-14 10:45"],
    ["每天早上 9 点喝水", "daily", "2026-12-15 09:00"],
    ["每周一到周五上午9点打卡", "weekdays", "2026-12-15 09:00"],
    ["每周五下午 5 点交周报", "weekly", "2026-12-18 17:00"],
    ["每周一三五早上9点跑步", "weekly", "2026-12-16 09:00"],
    ["隔周五下午五点开会", "weekly", "2026-12-18 17:00"],
    ["每月 10 号上午 9 点交房租", "monthly", "2027-01-10 09:00"],
    ["每月1号和15号上午9点交账单", "monthly", "2026-12-15 09:00"],
    ["每月最后一天晚上8点总结", "monthly", "2026-12-31 20:00"],
    ["每3天上午9点浇花", "interval", "2026-12-17 09:00"],
    ["每月第二个周五下午5点开会", "month_nth", "2027-01-08 17:00"],
    ["每年2月29号纪念日", "yearly", "2027-02-28 09:00"],
    ["每年农历八月十五上午9点团聚", "lunar_yearly", "2027-09-15 09:00"],
  ])("%s", async (text, mode, due) => {
    const fields = fromWords(text);
    expect(fields.mode).toBe(mode);
    const form = checked(fields);
    expect(form.value.due_at).toBe(due);
    const saved = await quickSaveAll(text, false, []);
    expect(saved.reminders).toHaveLength(1);
    expect(saved.reminders[0]).toMatchObject({ ...form.value, title: guess(text, []).reminder?.title });
  });

  it("不带日期的快捷待办仍然不响，进入编辑也不补时间", async () => {
    const { reminders } = await quickSaveAll("整理书架", false, []);
    expect(timeFields(reminders[0], now).mode).toBe("off");
    expect(checked(fresh()).value).toMatchObject({ due_at: NO_DATE, allday: false });
    expect(parseSentence("整理书架", now, [])).toHaveProperty("error");
  });

  it("多条可直接保存，表单不会只取第一条", async () => {
    const text = "每天早上9点和下午5点喝水";
    expect(parseSentence(text, now, [])).toMatchObject({ error: expect.stringContaining("随手记") });
    const saved = await quickSaveAll(text, false, []);
    expect(saved.reminders.map(r => r.due_at).sort()).toEqual(["2026-12-14 17:00", "2026-12-15 09:00"]);
  });

  it("笔记小框里输入周期能存回完整规则，只改钟点不丢周期", () => {
    const text = "每周五下午五点交周报";
    const schedule = checked(fromWords(text)).value;
    expect(noteSchedule(text, now)).toMatchObject({ schedule });
    expect(noteSchedule("明天下午三点", now, newReminder(schedule))).toMatchObject({
      schedule: { ...schedule, due_at: "2026-12-18 15:00" },
    });
    expect(noteSchedule("明天", now)).toMatchObject({ schedule: { due_at: "2026-12-15 09:00", allday: false } });
    expect(noteSchedule("每天早上9点和下午5点喝水", now)).toHaveProperty("error");
  });

  it("每月第一个工作日不能误存成每个工作日都响", async () => {
    const text = "每月第一个工作日早上9点开会";
    expect(parseSentence(text, now, [])).toMatchObject({ error: expect.stringContaining("暂不支持") });
    const ai = vi.spyOn(api, "aiParse");
    const saved = await quickSaveAll(text, true, []);
    expect(ai).not.toHaveBeenCalled();
    expect(saved.reminders[0]).toMatchObject({ title: text, due_at: NO_DATE, repeat: { kind: "none" } });
  });

  it("AI 丢掉多个钟点时保留本地预览的两条", async () => {
    const text = "每天早上9点和下午5点喝水";
    vi.spyOn(api, "aiParse").mockResolvedValue({ items: [{ type: "reminder", title: "喝水", due: "2026-12-14 17:00" }] });
    const result = await quickSaveAll(text, true, []);
    expect(result.reminders.map(r => r.due_at).sort()).toEqual(["2026-12-14 17:00", "2026-12-15 09:00"]);
  });

  it("单条 AI 结果遗漏明确的重复规则，按本地预览补回并保留备注", async () => {
    const text = "每周五下午5点交周报";
    const item = { type: "reminder", title: "交周报", due: "2026-12-18 17:00", detail: "发给同事" };
    vi.spyOn(api, "aiParse").mockResolvedValue({ items: [item] });
    const saved = await quickSaveAll(text, true, []);
    expect(saved.reminders[0]).toMatchObject({ ...checked(fromWords(text)).value, detail: item.detail });
  });

  it.each([
    ["从下周一开始每周五下午5点交周报", "2026-12-25 17:00", { kind: "weekly", days: [5] }],
    ["从2027年1月1日起每月15日早上9点交房租", "2027-01-15 09:00", { kind: "monthly", monthday: 15 }],
    ["从明年1月开始每月20号上午9点还款", "2027-01-20 09:00", { kind: "monthly", monthday: 20 }],
    ["隔周五下午5点开会", "2026-12-18 17:00", { kind: "weekly", days: [5] }],
    ["每周五下午五点交周报", "2026-12-18 17:00", { kind: "none" }],
    ["周一到周五早上9点打卡", "2026-12-15 09:00", { kind: "none" }],
  ] as const)("AI 标题改写不影响明确的周期和开始日 %s", async (text, due, repeat) => {
    vi.spyOn(api, "aiParse").mockResolvedValue({ items: [{ type: "reminder", title: "调整后的标题", due, repeat }] });
    const saved = await quickSaveAll(text, true, []);
    expect(saved.reminders[0]).toMatchObject({ ...checked(fromWords(text)).value, due_at: due });
  });

  it.each(["明天25点开会", "明天9:75开会", "2027年2月29日提醒我买票", "2月30日开会", "每月32号开会", "今天上午9点开会"])("无效或过期时间不能直接提交 %s", async text => {
    await expect(quickSaveAll(text, false, [])).rejects.toThrow();
    expect(api.saveReminder).not.toHaveBeenCalled();
  });

  it.each(["每月倒数第二个工作日交资料", "每月最后两个工作日对账", "每隔30分钟提醒我站起来", "每半小时提醒我喝水", "每小时喝水", "每月1号交租提前两天提醒我"])("无法表示的周期保留原句并明确提示 %s", async text => {
    const saved = await quickSaveAll(text, false, []);
    expect(saved.reminders[0]).toMatchObject({ title: text, due_at: NO_DATE, detail: expect.stringContaining("暂不支持") });
    expect(parseSentence(text, now, [])).toHaveProperty("error");
  });

  it.each([
    ["每周五零点十分开会提前半小时提醒我", ["2026-12-17 23:40", "2026-12-24 23:40", "2026-12-31 23:40"]],
    ["每月20号9点还信用卡提前2天提醒我", ["2026-12-18 09:00", "2027-01-18 09:00", "2027-02-18 09:00"]],
    ["每月15号还信用卡，提前2天提醒我", ["2027-01-13 09:00", "2027-02-13 09:00", "2027-03-13 09:00"]],
    ["每月1号交租提前一天提醒我", ["2026-12-31 09:00", "2027-01-31 09:00", "2027-02-28 09:00"]],
    ["每周一上午9点开会提前一天提醒", ["2026-12-20 09:00", "2026-12-27 09:00", "2027-01-03 09:00"]],
  ] as const)("提前量持续生效 %s", async (text, dates) => {
    const { reminders: [saved] } = await quickSaveAll(text, false, []);
    expect(saved.due_at).toBe(dates[0]);
    expect(checked(timeFields(saved, now)).dates.map(fmtDT)).toEqual(dates);
  });

  it("AI 成功时保留周期和标题，连接失败时按同一套本地规则保存", async () => {
    const text = "隔周五下午五点开会";
    const item = { type: "reminder", title: "例会", due: "2026-12-18 17:00", repeat: { kind: "weekly", every: 2, days: [5] } };
    vi.spyOn(api, "aiParse").mockResolvedValueOnce({ items: [item] }).mockRejectedValueOnce("超时");
    const result = await quickSaveAll(text, true, []);
    const fallback = await quickSaveAll(text, true, []);
    expect(result.aiFailed).toBe(false);
    expect(result.reminders[0].title).toBe("例会");
    expect(fallback.aiFailed).toBe(true);
    for (const r of [result.reminders[0], fallback.reminders[0]]) {
      expect(checked(timeFields(r, now)).value).toMatchObject(checked(fromWords(text)).value);
    }
  });
});

describe("设置、预览和编辑", () => {
  it("用开始日期和间隔周推算三次，切成单次后移除周期", () => {
    const f = fromWords("每两周五下午五点交周报");
    f.date = "2026-12-28";
    expect(checked(f).dates.map(fmtDT)).toEqual(["2027-01-01 17:00", "2027-01-15 17:00", "2027-01-29 17:00"]);
    expect(checked(changeMode(f, "none")).value.repeat).toEqual(emptyRepeat());
  });

  it.each([
    ["2026-12-17 23:39", "每周五零点十分开会提前半小时提醒我", "2026-12-17 23:40", "2026-12-24 23:40"],
    ["2026-12-17 23:40", "每周五零点十分开会提前半小时提醒我", "2026-12-24 23:40", "2026-12-31 23:40"],
    ["2026-12-20 21:30", "下周开始每天九点打卡", "2026-12-21 09:00", "2026-12-22 09:00"],
    ["2026-12-31 23:59", "下月开始每月15号上午九点还款", "2027-01-15 09:00", "2027-02-15 09:00"],
    ["2027-02-27 20:30", "每月1号交租提前一天提醒我", "2027-02-28 09:00", "2027-03-31 09:00"],
    ["2028-02-27 20:30", "每月1号交租提前一天提醒我", "2028-02-29 09:00", "2028-03-31 09:00"],
    ["2026-12-18 13:00", "工作日9点打卡提前一天提醒我", "2026-12-20 09:00", "2026-12-21 09:00"],
    ["2026-12-19 20:30", "每周末上午九点运动", "2026-12-20 09:00", "2026-12-26 09:00"],
    ["2026-12-19 20:30", "每两周周五下午5点交周报提前一天提醒", "2026-12-24 17:00", "2027-01-07 17:00"],
  ])("%s 录入 %s", (ref, text, due, next) => {
    const at = parseDT(ref)!;
    const hit = parseSentence(text, at, []);
    if ("error" in hit) throw new Error(hit.error);
    expect(hit.item.due).toBe(due);
    const checked = checkSchedule(timeFields(parsedReminder(hit.item), at), at);
    if ("error" in checked) throw new Error(checked.error);
    expect(checked.dates.slice(0, 2).map(fmtDT)).toEqual([due, next]);
  });

  it("月底遇到短月和重复日只算一次", () => {
    const f = fromWords("每月31号上午9点还款");
    f.repeat.monthdays = [31, 32];
    expect(checked(f).dates.map(fmtDT)).toEqual(["2026-12-31 09:00", "2027-01-31 09:00", "2027-02-28 09:00"]);
  });

  it("已暂停的周期保留原基准，切换和取消不修改原记录", () => {
    const r = newReminder({ due_at: "2026-11-06 09:00", repeat: { ...emptyRepeat(), kind: "weekly", days: [5], every: 2 }, snoozed_until: NO_DATE });
    const f = timeFields(r, now);
    expect(checked(f, true).value.due_at).toBe(r.due_at);
    expect(checked(f).value.due_at).toBe("2026-12-18 09:00");
    f.repeat.days.pop();
    expect(r.repeat.days).toEqual([5]);
    expect(checkSchedule(f, now)).toHaveProperty("error");
  });

  it("单次过期时拦住新建，允许只改原过期事项的标题", () => {
    const f = { ...fresh(), mode: "none" as const, time: "10:30" };
    expect(checkSchedule(f, now)).toHaveProperty("error");
    expect(checkSchedule(f, now, false, "2026-12-14 10:30")).toHaveProperty("value");
    expect(checked(changeMode(f, "daily")).value.due_at).toBe("2026-12-15 10:30");
  });

  it("清空时间、空选月份和无效间隔不能保存", () => {
    for (const mode of ["monthly", "interval", "yearly", "weekly"] as const) {
      const f = changeMode(fresh(), mode);
      Object.assign(f.repeat, { monthday: 0, every: NaN });
      expect(checkSchedule(f, now)).toHaveProperty("error");
    }
    expect(checkSchedule({ ...changeMode(fresh(), "daily"), time: "" }, now)).toHaveProperty("error");
  });
});


describe("星期简写与中文钟点的边界", () => {
  for (const days of ["一三五", "二四", "六日", "一、三、五", "一和三", "一和周三", "三、周五", "一、二", "二三四", "四五六", "二、三、四", "二四日"]) {
    it(`每周${days}后接中文或数字钟点`, () => {
      const expected = [...days].map(c => "一二三四五六日".indexOf(c) + 1).filter(Boolean);
      const clocks = { 十点: "10", 十一点: "11", 十二点: "12", "10点": "10", "11:00": "11", 九点: "09", 五点: "05", 七点: "07", 上午十点: "10" };
      for (const [clock, hour] of Object.entries(clocks)) {
        const hit = parseSentence(`每周${days} ${clock}锻炼`, now, []);
        expect(hit).toMatchObject({ item: { title: "锻炼", repeat: { days: expected }, due: expect.stringContaining(hour + ":00") } });
      }
    });
  }

  for (const start of ["下周", "下星期", "下个礼拜", "下月", "下个月"]) {
    it(`${start}开始的周期首日和预览一致`, () => {
      const min = start.includes("月") ? "2027-01-01" : "2026-12-21";
      for (const rule of ["每天", "工作日", "每周二", "每周五", "每两周周五", "每周一到周五", "每月15号", "每月第二个周五", "每月最后一天", "每3天"]) {
        const f = fromWords(`${start}开始${rule}早上9点打卡`);
        expect(f.date >= min).toBe(true);
        expect(f.time).toBe("09:00");
        expect(checked(f).value.due_at).toBe(f.date + " 09:00");
      }
    });
  }
});

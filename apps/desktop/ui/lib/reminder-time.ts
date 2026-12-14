import { nextAfter, weekday } from "@shared/recur";
import { fmtDT, isPaused, isRecurring, isUndated, NO_DATE, parseDT, timeOf, weekdayCn } from "@shared/util";
import { emptyRepeat, type Device, type Reminder, type Repeat, type RepeatKind } from "./api";
import { hasTime, inputProblem, parseLocal, type ParsedReminder } from "./parse";
import { dayDiff, whenText } from "./when";

export type TimeMode = Exclude<RepeatKind, "" | "month_last"> | "off" | "date";
export type TimeFields = { mode: TimeMode; date: string; time: string; repeat: Repeat };
export type Schedule = Pick<Reminder, "due_at" | "allday" | "repeat">;
type Checked = { error: string } | { value: Schedule; dates: Date[] };

export function timeFields(r: Schedule, now = new Date()): TimeFields {
  const next = new Date(now);
  next.setHours(next.getHours() + 1, 0, 0, 0);
  const due = r.due_at && !isUndated(r) ? r.due_at : fmtDT(next);
  const kind = r.repeat.kind;
  const mode = isUndated(r) ? "off" : kind === "month_last" ? "monthly" :
    kind && kind !== "none" ? kind : r.allday ? "date" : "none";
  // 编辑草稿时不要修改原对象，取消后保留原来的星期、月份和间隔。
  return { mode, date: due.slice(0, 10), time: timeOf(due), repeat: structuredClone(r.repeat) };
}

export function changeMode(fields: TimeFields, mode: TimeMode): TimeFields {
  if (fields.mode === mode) return fields;
  const base = parseDT(fields.date + " 00:00") ?? new Date();
  const repeat = emptyRepeat();
  if (mode !== "off" && mode !== "date") repeat.kind = mode;
  if (mode === "weekly") repeat.days = [weekday(base)];
  if (mode === "monthly") repeat.monthday = base.getDate();
  if (mode === "interval") repeat.every = 2;
  return { ...fields, mode, repeat };
}

/** 预览和保存共用。暂停时保留计算周期的基准，不把错过的提醒提前推进。 */
export function checkSchedule(f: TimeFields, now: Date, paused = false, keepPast?: string): Checked {
  if (f.mode === "off") return { value: { due_at: NO_DATE, repeat: emptyRepeat(), allday: false }, dates: [] };
  const allday = f.mode === "date";
  if (!f.date || f.date >= "9999" || f.date < "0001") return { error: "请选择有效日期" };
  if (!allday && !f.time) return { error: "请选择提醒时间" };
  const due = f.date + " " + (allday ? "09:00" : f.time);
  const base = parseDT(due);
  if (!base || fmtDT(base) !== due) return { error: "请检查日期和时间" };
  if (allday || f.mode === "none") {
    if (!allday && base <= now && keepPast !== due) return { error: "时间已过，请选择未来时间" };
    return { value: { due_at: due, repeat: emptyRepeat(), allday }, dates: [base] };
  }
  const r = f.repeat;
  if (r.kind === "yearly") {
    const month = r.month ?? 0;
    const day = r.monthday;
    // 允许 2 月 29 日，平年由周期规则落在 28 日。
    if (!Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(day) || day < 1 || day > new Date(2000, month, 0).getDate())
      return { error: "请检查每年提醒的月份和日期" };
  }
  if (r.kind === "weekly" && !r.days.length) return { error: "请至少选一个星期几" };
  if (r.kind === "monthly" && !r.monthday && !r.monthdays?.length) return { error: "请至少选一天" };
  if (r.kind === "weekly" && (!Number.isInteger(r.every) || r.every < 0)) return { error: "请填写有效的周数" };
  if (r.kind === "interval" && (!Number.isInteger(r.every) || r.every < 1)) return { error: "请填写有效的间隔天数" };
  const first = nextAfter(r, base, paused || base > now ? new Date(+base - 60000) : now);
  if (!first || first.getFullYear() >= 9999) return { error: "没有找到下次提醒，请检查重复规则和日期" };
  const dates = [first];
  if (!paused) {
    while (dates.length < 3) {
      const next = nextAfter(r, first, dates[dates.length - 1]);
      if (!next) break;
      dates.push(next);
    }
  }
  return { value: { due_at: fmtDT(first), repeat: r, allday: false }, dates };
}

export function previewTime(date: Date, now: Date) {
  const due = fmtDT(date);
  const day = whenText(due, now, true);
  const week = dayDiff(date, now) > 1 ? " " + weekdayCn(date) : "";
  return day + week + " " + timeOf(due);
}

/** 表单一次只能编辑一件事。快捷框和随手记仍可一次拆出多条。 */
export function parseSentence(text: string, now: Date, devices: Device[]): { item: ParsedReminder } | { error: string } {
  const items = parseLocal(text, now, devices);
  const problem = inputProblem(items, now);
  if (problem) return { error: problem };
  if (items.length > 1) return { error: "这句话包含多条内容，请在「随手记」里一起添加，或只填一条。" };
  const item = items[0];
  if (item?.type === "reminder" && item.due === NO_DATE && item.detail) return { error: item.detail };
  if (!item || !hasTime(item)) return { error: "没认出时间，试试「明天下午 3 点取快递」。" };
  return { item };
}

/** 笔记里的「设提醒」本身就表明要响。只写日期沿用早上九点，只改钟点时保留原周期。 */
export function noteSchedule(text: string, now: Date, current?: Reminder) {
  const hit = parseSentence(text, now, []);
  if ("error" in hit) return hit;
  const { item } = hit;
  const repeat = current && isRecurring(current.repeat) && !isRecurring(item.repeat) ? current.repeat : item.repeat;
  const fields = timeFields({ due_at: item.due, repeat, allday: false }, now);
  const checked = checkSchedule(fields, now, !!current && isPaused(current));
  if ("error" in checked) return checked;
  return { item, schedule: checked.value };
}

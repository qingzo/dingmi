import { lunarLabel, toLunar } from "./lunar";
import { monthdaysText } from "./recur";
import type { Reminder, Repeat, Tag, TagDef } from "./types";

// 分类：在「设置 → 分类」里自己增删改，几台电脑共用。提醒和笔记各一套（v0.3 起），每个窗口拿到设置后调用 setTags / setNoteCats
export const TAG_COLORS = ["blue", "orange", "pink", "purple", "green", "teal", "red", "amber", "gray"];
let tags: TagDef[] = [];
export const setTags = (list: TagDef[] | undefined) => (tags = list ?? []);
export const tagList = () => tags;
export const tagDef = (id: Tag | null | undefined) => (id ? tags.find((t) => t.id === id) : undefined);
/** 色板里的颜色，给 .tag / .chip.tagged / 色块用的 --c */
export const tagColor = (color: string) => `--c:var(--tc-${TAG_COLORS.includes(color) ? color : "gray"})`;
const tagSpan = (t: TagDef | undefined) => (t ? `<span class="tag" style="${tagColor(t.color)}">${esc(t.name)}</span>` : "");
const chips = (list: TagDef[], sel: Tag | null) =>
  list.map((t) => `<button type="button" class="chip tagged" style="${tagColor(t.color)}" data-tag="${esc(t.id)}" aria-pressed="${sel === t.id}">${esc(t.name)}</button>`).join("");
/** 提醒上的分类小标；分类已经删掉了就不显示 */
export const tagHtml = (id: Tag | null | undefined) => tagSpan(tagDef(id));
/** 编辑提醒时选分类的一排小圆片 */
export const tagChips = (sel: Tag | null) => chips(tags, sel);

// 笔记分类：笔记上存的 tag 是笔记分类的 id。分类可以一层套一层，就是笔记文件夹（需求-1.x 第 45.3 节）
let noteCats: TagDef[] = [];
/** 笔记文件夹最多几层、几个（和 settings.rs 一样） */
export const MAX_NOTE_DEPTH = 3;
export const MAX_NOTE_CATS = 60;
/** 按树排好：每个文件夹后面紧跟它下面的；上一层找不到的当最外层 */
function treeOrder(list: TagDef[]): TagDef[] {
  const ids = new Set(list.map((t) => t.id));
  const out: TagDef[] = [];
  const seen = new Set<string>();
  const walk = (p: string | null) => {
    for (const t of list) {
      if (seen.has(t.id) || (p === null ? !!t.parent && ids.has(t.parent) : t.parent !== p)) continue;
      seen.add(t.id);
      out.push(t);
      walk(t.id);
    }
  };
  walk(null);
  // 绕成圈的（不该有）放在最后
  return [...out, ...list.filter((t) => !seen.has(t.id))];
}
export const setNoteCats = (list: TagDef[] | undefined) => (noteCats = treeOrder(list ?? []));
/** 全部笔记分类，按树排好 */
export const noteCatList = () => noteCats;
export const noteCatDef = (id: Tag | null | undefined) => (id ? noteCats.find((t) => t.id === id) : undefined);
/** 上一层；没有（最外层、上一层被删了）是 undefined */
export const noteCatUp = (id: Tag | null | undefined) => noteCatDef(noteCatDef(id)?.parent);
/** 第几层：最外层是 0 */
export function noteCatDepth(id: Tag | null | undefined): number {
  let d = 0;
  for (let t = noteCatUp(id); t && d < MAX_NOTE_DEPTH; t = noteCatUp(t.id)) d++;
  return d;
}
/** 下面一层的 */
export const noteCatKids = (id: Tag | null) => noteCats.filter((t) => (id ? t.parent === id : !noteCatUp(t.id)));
/** 它自己和下面所有层的 id（绕成圈的最多走 MAX_NOTE_DEPTH 层） */
export const noteCatAll = (id: Tag, d = 0): Tag[] => [id, ...(d < MAX_NOTE_DEPTH ? noteCatKids(id).flatMap((k) => noteCatAll(k.id, d + 1)) : [])];
/** 从最外层写到它：「工作 / 长寿医院」 */
export function noteCatPath(id: Tag | null | undefined, sep = " / "): string {
  const names: string[] = [];
  for (let t = noteCatDef(id); t && names.length < MAX_NOTE_DEPTH; t = noteCatUp(t.id)) names.unshift(t.name);
  return names.join(sep);
}
export const noteCatHtml = (id: Tag | null | undefined) => {
  const t = noteCatDef(id);
  return t ? `<span class="tag" style="${tagColor(t.color)}">${esc(noteCatPath(id))}</span>` : "";
};
/** 选笔记分类的一排小圆片：子文件夹写全路径 */
export const noteCatChips = (sel: Tag | null) =>
  noteCats.map((t) => `<button type="button" class="chip tagged" style="${tagColor(t.color)}" data-tag="${esc(t.id)}" aria-pressed="${sel === t.id}">${esc(noteCatPath(t.id))}</button>`).join("");
const WD = ["日", "一", "二", "三", "四", "五", "六"];

export const $ = <T extends Element = HTMLElement>(s: string, r: ParentNode = document) => r.querySelector(s) as T;
export const $$ = <T extends Element = HTMLElement>(s: string, r: ParentNode = document) => [...r.querySelectorAll(s)] as T[];

/** 复制到剪贴板；网页的剪贴板接口用不了时退回老办法 */
export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;opacity:0";
    document.body.append(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
}

export const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const pad = (n: number) => String(n).padStart(2, "0");

export const dayStr = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const fmtDT = (d: Date) => `${dayStr(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;

export function parseDT(s: string | null | undefined): Date | null {
  const m = s?.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : null;
}

export const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes());

export const fireAt = (r: Reminder) => r.snoozed_until ?? r.due_at;
/** 待办（没定时间的提醒）存的时间，和 db.rs 的 NO_DATE 一样：旧版本永远等不到它（需求-1.x 第 40 节） */
export const NO_DATE = "9999-12-31 23:59";
/** 暂停只用于周期。原来的 due_at 是算下一次的基准，NO_DATE 只占用推迟字段。 */
export const isPaused = (r: { repeat: { kind?: string }; snoozed_until: string | null }) =>
  r.snoozed_until === NO_DATE && !!r.repeat.kind && r.repeat.kind !== "none";
export const isUndated = (r: Pick<Reminder, "due_at">) => r.due_at.startsWith("9999-");
/** 过点了没有：待办不会过点；只有日期的，那天过完才算 */
export function isLate(r: Reminder, now = new Date()): boolean {
  if (isUndated(r)) return false;
  const f = fireAt(r);
  if (r.allday) return f.slice(0, 10) < dayStr(now);
  const d = parseDT(f);
  return !!d && d < now;
}
export const timeOf = (s: string) => s.slice(11, 16);

/** 主窗口「今天」和桌面组件共用，不重复列出笔记内的复选框和计时中的任务。 */
export function undatedTasks(list: Reminder[]): Reminder[] {
  return list.filter(r => !r.done && !r.deleted_at && isUndated(r) && !isRunning(r) && !(r.note_uid && r.todo))
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
}

/** 倒计时只显示在当前设备会响的提醒。 */
export const ringsHere = (r: Pick<Reminder, "only_on">, me?: string) =>
  !r.only_on.length || (!!me && r.only_on.includes(me));

/** 正在做：点了「开始做」、还没完成（需求-1.x 第 45.2 节） */
export const isRunning = (r: { started_at?: string | null; done: boolean }) => !!r.started_at && !r.done;
/** 开始做到现在几毫秒 */
export function runMs(r: { started_at?: string | null }, now = Date.now()): number {
  const m = r.started_at?.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  return m ? Math.max(0, now - new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0)).getTime()) : 0;
}
/** 用了多久：「1 分钟」「25 分钟」「1 小时 20 分」（不到一分钟也算 1 分钟） */
export function durText(sec: number): string {
  const m = Math.max(1, Math.floor(sec / 60));
  return m < 60 ? `${m} 分钟` : `${Math.floor(m / 60)} 小时${m % 60 ? ` ${m % 60} 分` : ""}`;
}
/** 计时：「25:12」「1:20:05」 */
export function clockText(ms: number): string {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h ? `${h}:${pad(m)}` : m}:${pad(s % 60)}`;
}
export const weekdayCn = (d: Date) => "周" + WD[d.getDay()];

/** 今天 / 明天 / 后天 / 昨天 / 11月3日 周二 */
export function friendlyDay(s: string, withWeek = true): string {
  const d = parseDT(s);
  if (!d) return "";
  const today = new Date();
  const diff = Math.round(
    (new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() -
      new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) /
      86400000,
  );
  const names: Record<number, string> = { [-1]: "昨天", 0: "今天", 1: "明天", 2: "后天" };
  if (names[diff] !== undefined) return names[diff];
  const yr = d.getFullYear() !== today.getFullYear() ? `${d.getFullYear()}年` : "";
  return `${yr}${d.getMonth() + 1}月${d.getDate()}日${withWeek ? " " + weekdayCn(d) : ""}`;
}

export const friendlyDT = (s: string) => `${friendlyDay(s)} ${timeOf(s)}`;

const NTH = ["", "第一个", "第二个", "第三个", "第四个", "第五个"];

export function repeatLabel(r: Repeat, due?: string): string {
  const d = parseDT(due);
  switch (r.kind) {
    case "daily":
      return "每天";
    case "weekdays":
      return "工作日";
    case "weekly": {
      const days = r.days.length ? [...r.days].sort() : d ? [d.getDay() || 7] : [];
      const n = Math.max(1, r.every);
      if (days.length === 7 && n === 1) return "每天";
      return (n === 1 ? "每周" : `每${n === 2 ? "两" : ` ${n} `}周的周`) + days.map((x) => WD[x % 7]).join("、");
    }
    case "monthly":
      return r.monthdays?.length ? `每月 ${monthdaysText(r.monthdays)}` : `每月 ${r.monthday || d?.getDate() || 1} 号`;
    case "interval":
      return `每 ${Math.max(1, r.every)} 天`;
    case "yearly":
      return `每年 ${r.month || (d ? d.getMonth() + 1 : 1)} 月 ${r.monthday || d?.getDate() || 1} 日`;
    case "month_last":
      return "每月最后一天";
    case "month_nth": {
      const nth = r.nth || (d ? Math.ceil(d.getDate() / 7) : 1);
      return `每月${nth === -1 ? "最后一个" : NTH[nth] ?? ""}周${WD[(r.days[0] || (d ? d.getDay() || 7 : 1)) % 7]}`;
    }
    case "lunar_yearly": {
      // 农历的同时写上这次是公历几号
      const l = d ? toLunar(d) : null;
      const m = r.month || l?.month || 1;
      const md = r.monthday || l?.day || 1;
      return `每年农历${lunarLabel(m, md)}${d ? ` · ${d.getMonth() + 1}月${d.getDate()}日` : ""}`;
    }
    default:
      return "";
  }
}

export const isRecurring = (r: Repeat) => !!r.kind && r.kind !== "none";

export function greeting(h = new Date().getHours()) {
  if (h < 5) return "夜深了";
  if (h < 11) return "早上好";
  if (h < 13) return "中午好";
  if (h < 18) return "下午好";
  return "晚上好";
}

/** 2 分钟前 / 3 小时前 / 昨天 / 9月14日 */
export function ago(s: string): string {
  const d = new Date(s.replace(" ", "T"));
  if (isNaN(d.getTime())) return "";
  const sec = (Date.now() - d.getTime()) / 1000;
  if (sec < 60) return "刚刚";
  if (sec < 3600) return `${Math.floor(sec / 60)} 分钟前`;
  if (dayStr(d) === dayStr(new Date())) return `今天 ${s.slice(11, 16)}`;
  if (dayStr(d) === dayStr(addDays(new Date(), -1))) return "昨天";
  const yr = d.getFullYear() !== new Date().getFullYear() ? `${d.getFullYear()}年` : "";
  return `${yr}${d.getMonth() + 1}月${d.getDate()}日`;
}

export const hotkeyText = (s: string) => (s ? s.split("+").map((p) => p.trim()).join(" + ") : "未设置");

/** 把键盘事件转成快捷键字符串，比如 "Ctrl+Alt+N"；只按了修饰键时返回 null */
export function hotkeyFromEvent(e: KeyboardEvent): { combo: string; hasMod: boolean } | null {
  // e.code 是空的：程序模拟出来的按键（比如闪念输入取选中文字时按的复制），不是用户按的
  if (["Control", "Alt", "Shift", "Meta"].includes(e.key) || !e.code) return null;
  const mods: string[] = [];
  if (e.ctrlKey) mods.push("Ctrl");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  if (e.metaKey) mods.push("Super");
  let key = e.code;
  if (key.startsWith("Key")) key = key.slice(3);
  else if (key.startsWith("Digit")) key = key.slice(5);
  return { combo: [...mods, key].join("+"), hasMod: mods.length > 0 };
}

let toastTimer = 0;
export function toast(msg: string, el: HTMLElement = $("#toast")) {
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.hidden = true), 2400);
}

export function debounce<A extends unknown[]>(fn: (...a: A) => void, ms: number) {
  let t = 0;
  return (...a: A) => {
    clearTimeout(t);
    t = window.setTimeout(() => fn(...a), ms);
  };
}

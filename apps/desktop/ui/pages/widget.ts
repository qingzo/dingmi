// 桌面组件（UI设计.md U8、design/ui/u8-widget.html）：贴在桌面上的一张卡片，团子猫从顶边探头；
// 从上到下是日期和件数、下一条、今天、没定时间、待看、常用、输入框。默认不透明，设置里开了「毛玻璃」才透出壁纸（desk.rs）
import "../styles/ui.css";
import "../styles/widget.css";
import { isDark, mascotOn, onModeChange } from "../lib/look";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, errText, type Device, type Note, type Reminder, type Settings } from "../lib/api";
import { plain } from "@shared/md";
import { cat, type CatMood } from "@shared/mascot";
import { icon, type IconName } from "@shared/icons";
import { editPins, initPins, setPinsConfig } from "../lib/pins";
import { ReminderInputError } from "../lib/parse";
import { createQuickSaver, guess, picKey, type Pic } from "../lib/quick";
import { widgetLayout, widgetList } from "../lib/widget-list";
import { notesInFolder } from "../lib/note-scope";
import { mergeWidgetSnapshot, WIDGET_DEFAULTS, type WidgetSnapshot } from "../lib/widget-prefs";
import { T } from "../text/widget";
import {
  $, addDays, ago, clockText, dayStr, durText, esc, fireAt, friendlyDT, isLate, isPaused, isRecurring, isRunning, isUndated, undatedTasks, NO_DATE, noteCatDef, parseDT, ringsHere, runMs, setNoteCats, setTags, tagColor, timeOf, weekdayCn,
} from "@shared/util";

const win = getCurrentWindow();
const TOREAD = "toread";
const wrap = $("#wrap");
const scroller = $("#widget-scroll");
const content = $("#widget-content");

const S = {
  reminders: [] as Reminder[],
  notes: [] as Note[],
  settings: null as Settings | null,
  devices: [] as Device[],
  busy: false,
  /** 刚勾掉一条时，等勾选的动画放完再重画 */
  holdUntil: 0,
  /** 团子猫现在的样子；null 是还没画过 */
  mood: null as CatMood | null,
};

// 收起了哪几块，只记在这台电脑的这个组件里
const FOLD_KEY = "widget-fold";
let folded: string[] = [];
try {
  folded = JSON.parse(localStorage.getItem(FOLD_KEY) ?? "[]");
} catch {
  folded = [];
}

const hiddenPart = (p: string) => !!S.settings?.widget_hide.includes(p);
const hour = () => new Date().getHours();
/** 夜里 22:00–6:00 团子猫睡觉 */
const night = () => hour() >= 22 || hour() < 6;

// ---------- 画 ----------

/** 45 分钟后 / 2 小时 10 分钟后 / 明天 09:00 */
function countdown(f: string): string {
  const d = parseDT(f)!;
  const min = Math.max(0, Math.ceil((d.getTime() - Date.now()) / 60000));
  if (dayStr(d) !== dayStr(new Date())) return friendlyDT(f);
  if (min < 1) return T.soon;
  if (min < 60) return `${T.inMin(min)} · ${timeOf(f)}`;
  return `${T.inHour(Math.floor(min / 60), min % 60)} · ${timeOf(f)}`;
}

function todayLists() {
  const tk = dayStr(new Date());
  const pending = S.reminders.filter((r) => !r.done && fireAt(r).slice(0, 10) <= tk).sort((a, b) => fireAt(a).localeCompare(fireAt(b)));
  const done = S.reminders.filter(
    (r) => (r.done && r.completed_at?.startsWith(tk)) || (isRecurring(r.repeat) && r.last_done_at?.startsWith(tk)),
  );
  return { pending, done };
}

/** 明天要做的几件（夜里日期下面那一行用） */
function tomorrowCount() {
  const tm = dayStr(addDays(new Date(), 1));
  return S.reminders.filter((r) => !r.done && fireAt(r).slice(0, 10) === tm).length;
}

/** 团子猫：夜里睡觉；白天全做完了开心；今天没事也眯一会儿；平时睁眼 */
function setMood(pending: number, done: number) {
  const m: CatMood = night() ? "sleep" : pending ? "normal" : done ? "happy" : "sleep";
  if (m === S.mood) return;
  // 睡觉的 zz 一直轻轻飘；开心是刚做完最后一件时蹦一下（刚打开组件时不蹦）；减少动画时都不动
  const still = document.documentElement.dataset.motion === "reduce";
  const peek = $("#peek");
  peek.classList.toggle("play", !still && (m === "sleep" || (m === "happy" && S.mood !== null)));
  peek.innerHTML = cat(m);
  S.mood = m;
}

function renderHead(pending: number, doneN: number) {
  const now = new Date();
  const m = mascotOn();
  $("#w-day").textContent = T.date(now.getMonth() + 1, now.getDate());
  $("#w-wd").textContent = weekdayCn(now);
  const tm = !pending && hour() >= 22 ? tomorrowCount() : 0;
  $("#w-sub").innerHTML = pending ? T.left(pending) : tm ? T.tomorrow(tm) : doneN ? T.allDone(m) : T.free(m);
}

/** 正在做的那条（需求-1.x 第 45.2 节）：放在最上面，计时每秒走；完成、放下 */
function renderRun() {
  const r = S.reminders.find((x) => isRunning(x));
  const box = $("#run");
  box.hidden = !r;
  if (!r) return;
  box.dataset.rid = String(r.id);
  box.innerHTML = `${icon("timer", "s16")}<div class="m"><small class="lab"><span class="pulse"></span>${esc(T.running((r.started_at ?? "").slice(11, 16)))}</small><button class="t" title="${esc(r.title)}">${esc(r.title)}</button>
    <span class="clock num" id="run-clock">${clockText(runMs(r))}</span>
    <span class="bt"><button class="btn sm pri" data-runok="${r.id}">${icon("check")}${T.runDone}</button><button class="btn sm ghost" data-rundrop="${r.id}" title="${T.runDropTip}">${T.runDrop}</button></span></div>`;
}
setInterval(() => {
  const r = S.reminders.find((x) => isRunning(x));
  const c = document.querySelector("#run-clock");
  if (r && c) c.textContent = clockText(runMs(r));
}, 1000);

function renderNext() {
  const now = new Date();
  // 正在做的放在上面那块，不算下一条
  const me = S.devices.find(d => d.me)?.uid;
  const next = S.reminders
    .filter((r) => ringsHere(r, me) && !r.done && !r.allday && !isPaused(r) && !isUndated(r) && !isRunning(r) && (parseDT(fireAt(r)) ?? now) > now)
    .sort((a, b) => fireAt(a).localeCompare(fireAt(b)))[0];
  const box = $("#next");
  box.hidden = !next || hiddenPart("next");
  if (!next) return;
  box.dataset.rid = String(next.id);
  box.title = next.title;
  box.innerHTML = `${icon("bell", "s16")}<span class="m"><b>${esc(next.title)}</b><small class="num">${esc(countdown(fireAt(next)))}</small></span>`;
}

/** 前几天就该做、还没做的：写"昨天"或者日期 */
function pastDay(f: string) {
  const d = parseDT(f);
  if (!d || dayStr(d) >= dayStr(new Date())) return "";
  return dayStr(d) === dayStr(addDays(new Date(), -1)) ? T.yesterday : `${d.getMonth() + 1}/${d.getDate()}`;
}

function remRow(r: Reminder, done: boolean) {
  const f = fireAt(r);
  const late = !done && !isRunning(r) && isLate(r);
  // 周期提醒做完后已经排到下一次了，没法在这里取消
  const fixed = done && isRecurring(r.repeat);
  // 只有日期的：今天的写「全天」；正在做的写做了几分钟；点过开始做的，做完写用了多久
  const time = done
    ? (r.used_sec ? `<span class="used">${T.used(durText(r.used_sec))}</span> ` : "") + timeOf(r.completed_at ?? r.last_done_at ?? f)
    : isRunning(r)
      ? `<span class="runtm"><span class="pulse"></span>${durText(runMs(r) / 1000)}</span>`
      : isUndated(r) ? "" : pastDay(f) || (r.allday ? T.allDay : timeOf(f));
  return `<div class="it${done ? " done" : ""}${fixed ? " fixed" : ""}" data-rid="${r.id}">
    <button class="task" data-chk="${r.id}" ${fixed ? "disabled" : ""} aria-label="${fixed ? T.completed : done ? T.undo : T.done} ${esc(r.title)}">${icon("check")}</button>
    <button class="t" title="${esc(r.title)}">${esc(r.title)}</button><span class="tm num${late ? " late" : ""}">${time}</span></div>`;
}

/** 一块的标题：图标、名字，右边收起的箭头 */
function blockHead(id: string, ico: IconName, name: string) {
  const el = document.querySelector<HTMLElement>(`[data-fold="${id}"]`)!;
  const closed = folded.includes(id);
  el.innerHTML = `${icon(ico)}<span>${esc(name)}</span><span class="n">${icon("chevron-up")}</span>`;
  el.title = closed ? T.unfold : T.fold;
  el.setAttribute("aria-expanded", String(!closed));
}

function renderToday() {
  const { pending, done } = todayLists();
  renderHead(pending.length, done.length);
  setMood(pending.length, done.length);
  // 白天全做完了：「今天」那块换成一条「做完啦」
  const allOk = !night() && !pending.length && done.length > 0 && !hiddenPart("today");
  const ok = $("#allok");
  ok.hidden = !allOk;
  ok.innerHTML = allOk ? `${icon("circle-check", "s16")}<span>${esc(T.allOk(done.length, mascotOn()))}</span>` : "";
  $("#sec-today").hidden = allOk || hiddenPart("today");
  blockHead("today", "sun", T.today);
  const { rows, completed, more } = widgetList(pending, S.settings?.widget_today_limit ?? WIDGET_DEFAULTS.widget_today_limit, done);
  $("#today").innerHTML = rows.length || completed.length
    ? rows.map(r => remRow(r, false)).join("") + completed.map(r => remRow(r, true)).join("") +
      (more > 0 ? `<button class="morelink" data-go="today">${T.moreRows(more)}</button>` : "")
    : `<div class="none">${T.noToday}</div>`;
}

/** 待看那条右边的小字：带链接的写网站名，不然写什么时候记的 */
function noteSub(n: Note) {
  const url = `${n.title} ${n.body}`.match(/https?:\/\/[^\s)]+/)?.[0];
  try {
    if (url) return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    // 不是网址就写时间
  }
  return ago(n.created_at).replace(/ \d+:\d+$/, "");
}

function renderToread() {
  const c = noteCatDef(TOREAD);
  $("#sec-toread").hidden = !c || hiddenPart("toread");
  if (!c) return;
  blockHead("toread", "bookmark", c.name);
  const list = notesInFolder(S.notes, TOREAD).sort((a, b) => b.created_at.localeCompare(a.created_at));
  const { rows, more } = widgetList(list, S.settings?.widget_toread_limit ?? WIDGET_DEFAULTS.widget_toread_limit);
  $("#toread").innerHTML = rows.length
    ? rows.map(n => {
        const title = esc(n.title.trim() || plain(n.body).slice(0, 30) || T.blankNote);
        return `<button class="rd" data-nid="${n.id}" title="${title}"><span class="sq" style="${tagColor(c.color)}"></span><span class="t">${title}</span><small>${esc(noteSub(n))}</small></button>`;
      }).join("") + (more > 0 ? `<button class="morelink" data-go="toread">${T.moreRows(more)}</button>` : "")
    : `<div class="none">${esc(T.noToread(c.name))}</div>`;
}

function renderUndated() {
  const tasks = undatedTasks(S.reminders);
  const box = $("#sec-undated");
  box.hidden = !tasks.length || hiddenPart("undated");
  if (box.hidden) return;
  blockHead("undated", "list-todo", T.undated(tasks.length));
  const { rows, more } = widgetList(tasks, S.settings?.widget_undated_limit ?? WIDGET_DEFAULTS.widget_undated_limit);
  $("#undated").innerHTML = rows.map(r => remRow(r, false)).join("") +
    (more > 0 ? `<button class="morelink" data-go="todos">${T.moreUndated(more)}</button>` : "");
}

/** 定时刷新时还原原本聚焦的列表按钮。按记录定位，避免勾完一条后焦点落到另一条的完成按钮上。 */
function rememberListFocus() {
  const active = document.activeElement;
  if (!(active instanceof HTMLButtonElement) || !active.matches(".it button,.rd,.morelink,.run button")) return;
  const section = active.closest<HTMLElement>(".blk,.run")!;
  const keyboard = active.matches(":focus-visible");
  const action = ["data-nid", "data-chk", "data-runok", "data-rundrop", "data-go"].find(name => active.hasAttribute(name));
  const selector = action ? `[${action}="${active.getAttribute(action)}"]` : `[data-rid="${active.closest<HTMLElement>("[data-rid]")!.dataset.rid}"] .t`;
  return () => {
    const target = section.querySelector<HTMLButtonElement>(selector);
    if (section.hidden || !target || target.disabled) scroller.focus({ preventScroll: true });
    else target.focus({ preventScroll: !keyboard });
  };
}

function render() {
  const scrollTop = scroller.scrollTop;
  const restoreFocus = rememberListFocus();
  for (const el of document.querySelectorAll<HTMLElement>("[data-part]")) el.hidden = hiddenPart(el.dataset.part!);
  for (const id of ["today", "undated", "toread", "pins"]) $(`#sec-${id}`).classList.toggle("closed", folded.includes(id));
  blockHead("pins", "pin", T.pins);
  $<HTMLElement>('[data-m="pins"]').hidden = hiddenPart("pins");
  renderRun();
  renderNext();
  renderToday();
  renderUndated();
  renderToread();
  scroller.hidden = !content.querySelector(":scope > :not([hidden])");
  scroller.scrollTop = scrollTop;
  restoreFocus?.();
}

async function load() {
  [S.reminders, S.notes] = await Promise.all([api.listReminders(), api.listNotes()]);
  const wait = S.holdUntil - Date.now();
  if (wait > 0) setTimeout(render, wait);
  else render();
}

let earlyPrefs: WidgetSnapshot | undefined;
function applyText(s: WidgetSnapshot) {
  document.body.dataset.font = s.widget_font;
  document.body.dataset.size = s.widget_font_size;
}

async function loadSettings(s?: Settings) {
  S.settings = mergeWidgetSnapshot(s ?? (await api.getSettings()), S.settings ?? earlyPrefs);
  earlyPrefs = undefined;
  applyText(S.settings);
  setTags(S.settings.tags);
  setNoteCats(S.settings.note_cats);
  setPinsConfig(S.settings.launcher);
  S.devices = await api.listDevices().catch(() => []);
}

/** 不会变的那些字和图标 */
function paintStatic() {
  scroller.setAttribute("aria-label", T.lists);
  const mb = $("#menu-btn");
  mb.innerHTML = icon("ellipsis", "s16");
  mb.title = T.more;
  mb.setAttribute("aria-label", T.more);
  const mi = (m: string, ico: IconName, label: string) => `<button class="mi" data-m="${m}" role="menuitem">${icon(ico)}${label}</button>`;
  $("#menu").innerHTML =
    mi("open", "app-window", T.menu.open) +
    mi("move", "move", T.menu.move) +
    mi("pins", "pencil", T.menu.pins) +
    mi("parts", "settings-2", T.menu.parts) +
    '<div class="msep"></div>' +
    mi("off", "eye-off", T.menu.off);
  $("#in-ico").outerHTML = icon("sparkles");
  inp.placeholder = T.placeholder;
  inp.setAttribute("aria-label", T.inputLabel);
  $("#movebar").innerHTML = `<span>${T.moveHint}</span><button class="btn sm" id="move-home">${T.moveHome}</button><button class="btn sm pri" id="move-done">${T.moveDone}</button>`;
}

// ---------- 底色：不透明 / 毛玻璃 ----------

/** 毛玻璃上叠的颜色：这种风格的卡片色，半透明；设置里的「深浅」（0–100，50 是默认）调浓淡 */
function tint(): [number, number, number, number] {
  const v = getComputedStyle(document.documentElement).getPropertyValue("--surf").trim();
  const hex = /^#([0-9a-f]{6})$/i.exec(v)?.[1];
  const n = hex ? parseInt(hex, 16) : 0xfffcf8;
  const level = S.settings?.widget_glass_level ?? 50;
  const a = Math.round(Math.min(245, Math.max(64, (isDark() ? 0xc0 : 0xb0) + (level - 50) * 1.6)));
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, a];
}

/** 按设置换底（Rust 那边跟着改窗口大小，卡片在屏幕上不动），顺便显示出来（不抢焦点） */
async function applyLook() {
  if (document.body.classList.contains("moving")) return;
  const glass = await api.widgetShow(tint());
  // 系统上不了毛玻璃（Windows 10 等）就是不透明的
  document.body.classList.toggle("glass", glass);
  await fit(true);
}

// ---------- 窗口跟着卡片的高度走 ----------

let lastH = 0, lastMinH = 0, lastDpr = 0;
async function fit(force = false, startingMove = false) {
  const menu = $("#menu");
  const menuBottom = menu.hidden ? 0 : $("#w").offsetTop + menu.offsetTop + menu.scrollHeight + 12;
  // 从内容顶部量到首个可操作项的底部，带上前面的标题和间距，不随列表滚动而变。
  const list = content.getBoundingClientRect();
  const first = content.querySelector(":scope > :is(.run, .next):not([hidden]), :scope > .blk:not([hidden], .closed) :is(.it, .rd, .pin)")
    ?? content.querySelector(":scope > :not([hidden])");
  const { fixed, height, minHeight } = widgetLayout(
    wrap.getBoundingClientRect().height, scroller.getBoundingClientRect().height,
    list.height, menuBottom, first ? first.getBoundingClientRect().bottom - list.top : 0,
  );
  scroller.style.setProperty("--fixed", `${fixed}px`);
  // 移动期间不可按上一次记住的位置重新摆放。
  if (document.body.classList.contains("moving") && !startingMove) return;
  if (force || height !== lastH || minHeight !== lastMinH || devicePixelRatio !== lastDpr) {
    lastH = height;
    lastMinH = minHeight;
    lastDpr = devicePixelRatio;
    await api.fitWindow(height, minHeight);
  }
}
// 更新列表可用高度本身会影响 wrap，下一帧再量，避免在 ResizeObserver 回调内改变被观测元素。
const resize = new ResizeObserver(() => requestAnimationFrame(() => fit()));
for (const el of [wrap, content, ...content.children, $("#form"), $("#menu"), $("#movebar")]) resize.observe(el);
window.addEventListener("resize", () => fit());
function watchDpr() {
  matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener("change", () => {
    watchDpr();
    fit();
  }, { once: true });
}
watchDpr();

// ---------- 点 ----------

function closeMenu() {
  if ($("#menu").contains(document.activeElement)) $("#menu-btn").focus();
  $("#menu").hidden = true;
  $("#menu-btn").setAttribute("aria-expanded", "false");
  fit();
}

async function menuAction(m: string) {
  closeMenu();
  if (m === "open") await api.openWindow("main");
  else if (m === "parts") await api.openMainNav("settings", undefined, undefined, "widget", "parts");
  else if (m === "off") await api.widgetOff();
  else if (m === "pins") {
    setFold("pins", false);
    editPins();
    $("#sec-pins").scrollIntoView({ block: "nearest" });
    $("#pins-edit").focus();
  } else if (m === "move") {
    document.body.classList.add("moving");
    $("#movebar").hidden = false;
    await fit(true, true);
    $("#move-done").focus();
  }
}

function setFold(id: string, closed: boolean) {
  folded = closed ? [...new Set([...folded, id])] : folded.filter((x) => x !== id);
  try {
    localStorage.setItem(FOLD_KEY, JSON.stringify(folded));
  } catch {
    // 存不下也没关系，只是下次不记得
  }
  render();
}

async function check(id: number, btn: HTMLElement) {
  const row = btn.closest<HTMLElement>(".it")!;
  if (row.classList.contains("fixed")) return;
  const undo = row.classList.contains("done");
  row.classList.toggle("done", !undo);
  S.holdUntil = Date.now() + 600;
  try {
    await api.reminderAction(id, undo ? "undo" : "done");
  } catch {
    row.classList.toggle("done", undo);
  }
}

$("#w").addEventListener("click", async (e) => {
  const el = e.target as HTMLElement;
  if (document.body.classList.contains("moving")) return;
  if (el.closest("#menu-btn")) {
    const menu = $("#menu");
    menu.hidden = !menu.hidden;
    $("#menu-btn").setAttribute("aria-expanded", String(!menu.hidden));
    fit();
    return;
  }
  const m = el.closest<HTMLElement>("[data-m]");
  if (m) return menuAction(m.dataset.m!);
  if (!$("#menu").hidden && !el.closest("#menu")) return closeMenu();
  const chk = el.closest<HTMLElement>("[data-chk]");
  if (chk) return check(Number(chk.dataset.chk), chk);
  const run = el.closest<HTMLElement>("[data-runok], [data-rundrop]");
  if (run) return void api.reminderAction(Number(run.dataset.runok ?? run.dataset.rundrop), run.dataset.runok ? "done" : "drop").catch(() => {});
  const fold = el.closest<HTMLElement>("[data-fold]");
  if (fold) return setFold(fold.dataset.fold!, !folded.includes(fold.dataset.fold!));
  const go = el.closest<HTMLElement>("[data-go]");
  if (go?.dataset.go === "todos") return api.openMainNav("todos");
  if (go) return go.dataset.go === "today" ? api.openMainNav("today") : api.openMainNav("notes", undefined, undefined, TOREAD);
  const rem = el.closest<HTMLElement>("[data-rid]");
  if (rem) return api.openMainNav("reminders", undefined, Number(rem.dataset.rid));
  const note = el.closest<HTMLElement>("[data-nid]");
  if (note) return api.openMainNav("notes", Number(note.dataset.nid));
});

// 移动位置：按住卡片拖（交给系统拖窗口），放好点「好了」记住
wrap.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || !document.body.classList.contains("moving") || (e.target as HTMLElement).closest(".movebar button")) return;
  win.startDragging();
});
async function endMove(reset = false) {
  try {
    await api.widgetPlace(reset);
  } finally {
    document.body.classList.remove("moving");
    $("#movebar").hidden = true;
    $("#menu-btn").focus();
    await applyLook();
  }
}
$("#movebar").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("button");
  if (b?.id === "move-done") endMove();
  else if (b?.id === "move-home") endMove(true);
});

// ---------- 记一句 ----------

const inp = $<HTMLInputElement>("#inp");
const pre = $("#pre");
let preTimer = 0;

/** 粘的截图（需求-1.x 第 47.2 节）：和快捷框一样最多 4 张、同一张不重复；地方小，输入框下面只写「已粘 N 张图」 */
const PICS_MAX = 4;
const pics: Pic[] = [];
const saveQuick = createQuickSaver();
function renderPics() {
  const box = $("#wpics");
  box.hidden = !pics.length;
  box.innerHTML = pics.length ? `${icon("image")}<span>${esc(T.pics(pics.length))}</span><button type="button" class="lnk" data-picsdrop>${esc(T.picsDrop)}</button>` : "";
}
// 剪贴板里有文字时照常粘文字
inp.addEventListener("paste", async (e) => {
  const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
  if (!files.length || e.clipboardData?.getData("text/plain").trim()) return;
  e.preventDefault();
  for (const f of files) {
    if (pics.length >= PICS_MAX) {
      pre.className = "pv bad";
      pre.textContent = T.picsFull(PICS_MAX);
      break;
    }
    const bytes = new Uint8Array(await f.arrayBuffer());
    if (!pics.some((p) => picKey(p.bytes) === picKey(bytes))) pics.push({ bytes, mime: f.type, name: f.name || T.picOnly });
  }
  renderPics();
});
$("#wpics").addEventListener("click", (e) => {
  if (S.busy || !(e.target as HTMLElement).closest("[data-picsdrop]")) return;
  pics.length = 0;
  renderPics();
  inp.focus();
});

/** 回车：提醒 · 明天 09:00 */
function preview(v: string) {
  if (!v) return "";
  const g = guess(v, S.devices);
  if (g.problem) return `<span style="color:var(--warn)">${esc(g.problem)}</span>`;
  const what = [g.reminder && `${T.asReminder} · ${g.reminder.when}`, g.note && (g.reminder ? T.alsoNote : `${T.asNote} · ${T.toNotebook}`), g.place && T.onlyOn(g.place)]
    .filter(Boolean)
    .join("，");
  // 说得含糊：先定的时间怎么来的，接着补一句时间这里就变
  const vague = g.reminder?.guess ? `<span style="color:var(--warn)"> · ${esc(g.reminder.guess)}</span>` : "";
  return `${T.enter}<b>${esc(what)}</b>${vague}${S.settings?.ai_key ? `<span> · ${T.aiCheck}</span>` : ""}`;
}

inp.addEventListener("input", () => {
  clearTimeout(preTimer);
  pre.className = "pv";
  pre.innerHTML = preview(inp.value.trim());
});

$("#form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const typed = inp.value.trim();
  if ((!typed && !pics.length) || S.busy) return;
  // 只粘了图、没写字：存成一条笔记（和快捷框一样）
  const v = typed || T.picOnly;
  const useAI = !!S.settings?.ai_key && !!typed;
  S.busy = true;
  inp.disabled = true;
  pre.className = "pv";
  pre.innerHTML = `<span class="spin"></span>${useAI ? T.thinking : T.saving}`;
  try {
    const snapshot = pics.slice();
    const { items } = await saveQuick(v, useAI, S.devices, !typed, snapshot);
    pics.splice(0, snapshot.length);
    renderPics();
    const r = items.find((i) => i.type === "reminder");
    const n = items.find((i) => i.type === "note");
    pre.textContent = r && r.type === "reminder" ? (r.due === NO_DATE ? T.savedTodo(r.title) : T.savedRem(friendlyDT(r.due), r.title, !!n)) : T.savedNote(n?.title || v);
    pre.className = "pv ok";
    inp.value = "";
    preTimer = window.setTimeout(() => {
      if (!inp.value) pre.innerHTML = "";
    }, 3000);
  } catch (err) {
    pre.className = "pv bad";
    pre.textContent = err instanceof ReminderInputError ? err.message : T.saveFail(errText(err));
  } finally {
    S.busy = false;
    inp.disabled = false;
    inp.focus();
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (document.body.classList.contains("moving")) return endMove();
  if (!$("#menu").hidden) return closeMenu();
  if (document.activeElement === inp && !S.busy) {
    inp.value = "";
    pre.innerHTML = "";
    pics.length = 0;
    renderPics();
    inp.blur();
  }
});

// ---------- 启动 ----------

(async () => {
  paintStatic();
  await initPins(() => !hiddenPart("pins"));
  // 先订阅再读初始设置，避免启动过程中丢掉滑块的最后一次更新。
  await listen<WidgetSnapshot>("widget-prefs-changed", (e) => {
    if (!S.settings) {
      earlyPrefs = mergeWidgetSnapshot(e.payload, earlyPrefs);
      return;
    }
    if (e.payload.widget_revision <= S.settings.widget_revision) return;
    Object.assign(S.settings, e.payload);
    applyText(S.settings);
    render();
    // 宽度和高度由原生端按设置计算，内容等高时也要重新申请。
    void fit(true);
  });
  await loadSettings();
  await load();
  await fit();
  // 画好了再摆好、显示
  await applyLook();
  onModeChange(() => applyLook());

  listen("data-changed", () => load());
  listen<Settings>("settings-changed", async (e) => {
    await loadSettings(e.payload);
    // 关掉团子猫、换了风格：猫和带猫的那几句跟着换
    S.mood = null;
    render();
    await applyLook();
  });
  // 倒计时、「今天」、团子猫睡没睡跟着时间走
  setInterval(() => {
    render();
    // 拔屏、移动任务栏后，窗口可能没有收到 resize。
    fit(true);
  }, 30000);
})();

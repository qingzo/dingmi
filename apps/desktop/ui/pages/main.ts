// 主窗口（UI设计.md U6、design/ui/u6-main.html）：标题栏、侧栏（今天、提醒、笔记本、提醒分类、专注、设置）和右边的内容面板。
// 这里有今天、提醒、笔记本的列表、回收站、改提醒的抽屉、Ctrl K 搜索；设置在 settings.ts（U9）。
// 笔记的正文和编辑器照旧用 @shared/md、lib/editor.ts（另有人按 U7 在改），这里只换外面的框
import "../styles/ui.css";
import "../styles/mainwin.css";
import { mascotOn, scaleWithFontSize } from "../lib/look";
import { portable } from "../lib/api";
import { onEditorFlush, withDetachedNote } from "../lib/editor-flush";
import { NoteSession, NoteWrites } from "../lib/note-writes";
import { noteDestination, notesInFolder } from "../lib/note-scope";
import { trackDrawerDraft } from "../lib/drawer-draft";
import { isPaused, undatedTasks } from "@shared/util";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { attachPics, picKey, type Pic } from "../lib/quick";
import {
  api, errText, newNote, newReminder, type AttachmentInfo, type Checklist, type ChecklistId, type FocusInfo, type InboxEntry, type Nav, type Note, type Reminder,
  type RepeatKind, type Settings, type SyncStatus, type Tag, type TagDef, type TermsView, type TrashKind, type UpdateStatus,
} from "../lib/api";
import { attachmentSrc, detailText, findTables, highlight, inline, joinSubs, plain, renderMd, setAttachmentDir, setFileInfo, setFileSaveButton, setTableGridButton, setTodo, shrunkMuch, snippet, splitSubs, subsLabel, todos, type Sub } from "@shared/md";
import { captureDrafts, tableClick, tableInput, tableKey, tableStates, type TableCtx } from "@shared/tables";
import { lightboxFrom } from "../lib/lightbox";
import { attView } from "../lib/official";
import { createNoteEditor, EDIT_KEYS, fillToolbar, type NoteEditor } from "../lib/editor";
import { askRemind } from "../lib/remindpop";
import { openTableGrid } from "../lib/tablegrid";
import { hasTime, inputProblem, parsedReminder, parseLocal, saveParsed, smartParse, type ParsedItem } from "../lib/parse";
import { newCatButton, openCatInput, type CatField } from "../lib/catnew";
import { askTidy } from "../lib/tidyask";
import { dayDiff } from "../lib/when";
import { icon, type IconName } from "@shared/icons";
import { appIcon, cat, type CatMood } from "@shared/mascot";
import {
  $, $$, addDays, ago, copyText, dayStr, debounce, durText, esc, fireAt, fmtDT, greeting, hotkeyText, isLate, isRecurring, isRunning, isUndated, MAX_NOTE_CATS, MAX_NOTE_DEPTH, NO_DATE,
  noteCatAll, noteCatDef, noteCatDepth, noteCatHtml, noteCatKids, noteCatList, noteCatPath, noteCatUp, parseDT, repeatLabel, runMs, setNoteCats, setTags, TAG_COLORS, tagColor, tagHtml, tagList, timeOf,
  weekdayCn,
} from "@shared/util";
import { mountReminderTime, sentenceButton, sentencePanel } from "../lib/reminder-fields";
import { canBatch } from "../lib/batch";
import { openBatch } from "../lib/batch-dialog";
import { mergeWidgetSnapshot } from "../lib/widget-prefs";
import { armed, hideModal, hooks, M, modalOpen, S, type View } from "./main-state";
import { loadOtp, openOtpAdd } from "./otp";
import {
  focusSettingsSearch, openSettings, pct, recordKey, renderAboutRows, renderSettings, settingsOnChange, settingsOnSync, showUpdateNotes, startUpdate, stopRecording, TOO_OLD,
} from "./settings";
import { expiringSoon, showRenew } from "./settings-sync";
import { T } from "../text/main";
import { T as TN, whenShort } from "../text/notes";

scaleWithFontSize();

/** 附件单个最大多大（和电脑端、手机网页、服务器一致） */
const MAX_ATTACHMENT = 50 * 1024 * 1024;
/** 手机发来的先显示几条，多了收起来 */
const INBOX_SHOW = 3;
/** 回收站里放多少天 */
const TRASH_DAYS = 30;
/** 搜索每组最多几条 */
const MAX_HITS = 6;

const appWin = getCurrentWindow();
const I = (n: IconName, cls = "") => icon(n, cls);

// ---------- 框上的字和图标：index.html 里只有框，字从 text/main.ts 填 ----------

type UiKey = keyof typeof T.ui;
$$("[data-t]").forEach((el) => (el.textContent = T.ui[el.dataset.t as UiKey]));
$$("[data-tt]").forEach((el) => {
  el.title = T.ui[el.dataset.tt as UiKey];
  if (!el.textContent?.trim()) el.setAttribute("aria-label", el.title);
});
$$<HTMLInputElement>("[data-tp]").forEach((el) => (el.placeholder = T.ui[el.dataset.tp as UiKey]));
$$("[data-ic]").forEach((el) => el.insertAdjacentHTML("afterbegin", I(el.dataset.ic as IconName)));
// 左上角用程序图标（暖橘方块），不跟风格变
$("#logo").innerHTML = appIcon(22);

$("#w-min").onclick = () => appWin.minimize();
$("#w-max").onclick = () => appWin.toggleMaximize();
$("#w-close").onclick = () => appWin.close();

// ---------- 小提示：底下中间一条，能带「撤销」 ----------

let sayTimer = 0;
function say(msg: string, undo?: () => unknown) {
  const el = $("#toast");
  el.innerHTML = `<span>${esc(msg)}</span>${undo ? `<button class="undo">${T.undo}</button>` : ""}`;
  el.hidden = false;
  if (undo)
    el.querySelector<HTMLElement>(".undo")!.onclick = () => {
      el.hidden = true;
      void Promise.resolve(undo()).catch((err) => say(errText(err)));
    };
  clearTimeout(sayTimer);
  sayTimer = window.setTimeout(() => (el.hidden = true), undo ? 5000 : 2400);
}

// ---------- 数据 ----------

async function load() {
  let atts: AttachmentInfo[];
  [S.reminders, S.notes, S.trash, S.inbox, S.devices, atts] = await Promise.all([
    api.listReminders(),
    api.listNotes(),
    api.listTrash(),
    api.inboxList(),
    api.listDevices(),
    api.listAttachments(),
  ]);
  S.atts = new Map(atts.map((a) => [a.file, a]));
  setFileInfo((f) => {
    const a = S.atts.get(f);
    return a && attView(a, S.devices);
  });
  renderAll();
  autoOrganize();
}

/** 点了文件：用默认程序打开；文件在别的设备上、这台还没下载的，先从服务器下载（几十 MB 要等一会儿） */
async function openFile(card: HTMLElement) {
  const file = card.dataset.file!;
  if (card.classList.contains("busy")) return;
  const info = S.atts.get(file);
  const fm = card.querySelector(".fm");
  if (info && !info.local) {
    card.classList.add("busy");
    if (fm) fm.textContent = T.downloading;
  }
  try {
    if (await api.openAttachment(file)) say(TN.fileRevealed);
  } catch (err) {
    say(errText(err));
  } finally {
    card.classList.remove("busy");
  }
}

/** 「只在 公司电脑」：指定了设备的提醒 */
function onlyOnLabel(only: string[]) {
  return T.onlyOn(only.map((u) => S.devices.find((d) => d.uid === u)?.name ?? T.somePc).join("、"));
}

function renderAll() {
  renderCounts();
  renderToday();
  renderInbox();
  renderReminders();
  renderNotes();
  renderTrash();
  void loadOtp();
  // 多选的：删掉了的不再算，重画后标回来
  [...pickR].forEach((id) => S.reminders.some((x) => x.id === id) || pickR.delete(id));
  [...pickN].forEach((id) => S.notes.some((x) => x.id === id) || pickN.delete(id));
  paintPicks();
}

// ---------- 时间怎么写（U13：今天写「14:00」，这周写「周三 15:00」，更远写「11 月 12 日」，跨年才写年份） ----------

const byFire = (a: Reminder, b: Reminder) => fireAt(a).localeCompare(fireAt(b));
const todayKey = () => dayStr(new Date());

const dateCn = (d: Date) => (d.getFullYear() === new Date().getFullYear() ? T.date(d.getMonth() + 1, d.getDate()) : T.dateY(d.getFullYear(), d.getMonth() + 1, d.getDate()));

/** 列表右边那一栏。loose：不在「今天」「明天」组里，明天也要写出来 */
function timeCol(f: string, loose = false): string {
  if (f === NO_DATE) return "";
  const d = parseDT(f);
  if (!d) return "";
  const n = dayDiff(d);
  if (n === 0 || (n === 1 && !loose)) return timeOf(f);
  if (n === 1) return `${T.tomorrow} ${timeOf(f)}`;
  if (n === -1) return `${T.yesterday} ${timeOf(f)}`;
  if (n > 1 && n < 7) return `${weekdayCn(d)} ${timeOf(f)}`;
  return dateCn(d);
}

/** 写全：11 月 6 日 周四 14:00 */
function fullWhen(f: string) {
  const d = parseDT(f);
  return d ? `${dateCn(d)} ${weekdayCn(d)} ${timeOf(f)}` : "";
}

/** 一条提醒右边那一栏：待办不写；只有日期的，今天（不在「今天」「明天」组里时只有今天）写「全天」，别的天写哪天 */
function remTime(r: Reminder, loose = false): string {
  if (isPaused(r)) return "已暂停";
  if (isUndated(r)) return "";
  const f = fireAt(r);
  if (!r.allday) return timeCol(f, loose);
  const d = parseDT(f);
  if (!d) return "";
  const n = dayDiff(d);
  if (n === 0 || (n === 1 && !loose)) return T.allDay;
  if (n === 1) return T.tomorrow;
  if (n === -1) return T.yesterday;
  if (n > 1 && n < 7) return weekdayCn(d);
  return dateCn(d);
}

/** 写全的时间：待办写「待办」，只有日期的不写钟点 */
function remWhen(r: Pick<Reminder, "due_at" | "snoozed_until" | "allday">): string {
  if (isUndated(r)) return T.ui.rmUndated;
  const f = r.snoozed_until ?? r.due_at;
  const d = parseDT(f);
  return !r.allday ? fullWhen(f) : d ? `${dateCn(d)} ${weekdayCn(d)}` : "";
}

/** 存好以后底下那句话 */
function savedSay(r: Reminder) {
  if (isPaused(r)) return "已保存，提醒仍处于暂停状态";
  return isUndated(r) ? T.savedTodo : r.allday ? T.savedDay(remWhen(r)) : T.savedRem(fullWhen(fireAt(r)));
}

/** 做完的时间：今天写钟点，别的天写日期 */
function doneTime(r: Reminder) {
  const s = r.completed_at ?? r.last_done_at ?? fireAt(r);
  const d = parseDT(s);
  return d && dayDiff(d) !== 0 ? dateCn(d) : timeOf(s);
}

function todayData() {
  const now = new Date();
  const tk = todayKey();
  const tm = dayStr(addDays(now, 1));
  // 正在做的（点了「开始做」，需求-1.x 第 45.2 节）单独放在最上面
  const running = S.reminders.filter((r) => isRunning(r));
  const active = S.reminders.filter((r) => !r.done && !isPaused(r) && !isUndated(r) && !isRunning(r));
  const late = active.filter((r) => isLate(r, now)).sort(byFire);
  const today = active.filter((r) => fireAt(r).slice(0, 10) === tk && !isLate(r, now)).sort(byFire);
  const doneToday = S.reminders.filter(
    (r) => (r.done && r.completed_at?.startsWith(tk)) || (isRecurring(r.repeat) && r.last_done_at?.startsWith(tk)),
  );
  const tomorrow = active.filter((r) => fireAt(r).slice(0, 10) === tm).sort(byFire);
  // 待办：没定时间的，先记的在前
  const undated = undatedTasks(S.reminders);
  return { running, late, today, doneToday, tomorrow, undated };
}

const count = (n: number) => (n ? String(n) : "");
const matchTag = (r: Reminder, t: Tag) => r.tag === t || (t === "cycle" && isRecurring(r.repeat));

function renderCounts() {
  const { running, late, today } = todayData();
  const active = S.reminders.filter((r) => !r.done && !isPaused(r));
  $("#n-today").textContent = count(running.length + late.length + today.length);
  $("#n-rem").textContent = count(active.length);
  $("#n-notes").textContent = count(S.notes.length);
  // 在笔记本页，侧栏下面那组换成笔记文件夹（需求-1.x 第 45.3 节）
  const nb = S.view === "notes";
  $("#tags-sec").hidden = $("#side-tags").hidden = nb;
  $("#nf-sec").hidden = $("#side-folders").hidden = !nb;
  if (nb) renderFolders();
  // 侧栏的提醒分类：点一下只看这一类
  $("#side-tags").innerHTML = tagList()
    .map((t) => {
      const on = S.view === "reminders" && S.rTag === t.id;
      return `<button class="sb-cat${on ? " on" : ""}" data-tagnav="${esc(t.id)}" style="${tagColor(t.color)}" title="${esc(t.name)}"><span class="sq"></span><span class="lb">${esc(t.name)}</span><span class="n num">${count(active.filter((r) => matchTag(r, t.id)).length)}</span></button>`;
    })
    .join("");
  // 侧栏高亮（回收站从设置里进去，仍然亮着「设置」；点了分类时亮分类）
  const cur = S.view === "trash" ? "settings" : S.view;
  $$(".sbar .nv[data-view]").forEach((b) => {
    if (b.dataset.view === cur && !(cur === "reminders" && S.rTag)) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
}

// ---------- 提醒的一行 ----------

/** 抽屉里正在改的那条，列表里标出来 */
let editingRid = 0;

/** 多选（需求-1.x 第 47.2 节）：选中的待办、笔记；anchor 是上次点的那条（Shift 点从它选到这条） */
const pickR = new Set<number>();
const pickN = new Set<number>();
let anchorR = 0;
let anchorN = 0;

/** 笔记正文里的图片（附件的文件名） */
const noteImages = (body: string) => [...body.matchAll(/!\[[^\]]*\]\(att:([\w.-]+)\)/g)].map((x) => x[1]);

/** 这条待办的图片（附件的文件名） */
const remPics = (r: Reminder) => r.pics ?? [];

/** 以前关联的笔记（需求-1.x 第 42.2 节；第 47.1 节以后不再新建关联，旧的照旧显示）：笔记里的待办设的提醒是那篇笔记，或者关联了这条提醒的笔记 */
const linkedNote = (r: Reminder) => S.notes.find((n) => (r.note_uid ? n.uid === r.note_uid : n.reminder_id === r.id));

/** 一行待办：圆形完成勾、标题和补充说明、小图标、分类、时间；鼠标停上去时间换成改、推迟、删除 */
function remRow(r: Reminder, o: { done?: boolean; loose?: boolean } = {}) {
  const paused = !o.done && isPaused(r);
  const running = !o.done && isRunning(r);
  const late = !o.done && !running && isLate(r);
  const rec = isRecurring(r.repeat);
  const note = linkedNote(r);
  const pics = remPics(r).length;
  const ico = (n: IconName, tip: string) => `<span class="ico" title="${esc(tip)}">${I(n)}</span>`;
  const icons = [
    pics ? `<span class="ico picn num" title="${esc(T.picsN(pics))}">${I("image")}${pics}</span>` : "",
    note ? ico("notebook-pen", r.note_uid ? T.fromNote(note.title) : T.withNote(note.title)) : "",
    !o.done && !paused && !running && r.snoozed_until ? ico("alarm-clock", T.snoozed(r.snooze_count)) : "",
    rec ? ico("repeat", repeatLabel(r.repeat, r.due_at)) : "",
    r.only_on.length ? ico("monitor", onlyOnLabel(r.only_on)) : "",
    r.state === 2 && !o.done ? ico("moon", T.held) : "",
  ].join("");
  const tags = [
    r.vague && !o.done ? `<span class="tag" style="--c:var(--accent)" title="${esc(T.vagueTip)}">${T.vague}</span>` : "",
    r.urgent ? `<span class="tag" style="--c:var(--danger)">${I("zap")}${T.urgent}</span>` : "",
    r.tag && !(rec && r.tag === "cycle") ? tagHtml(r.tag) : "",
  ].join("");
  const btn = (act: string, ic: IconName, tip: string) => `<button class="btn sm ghost icon" data-ract="${act}" title="${tip}" aria-label="${tip}">${I(ic)}</button>`;
  // 待办没有时间，不能推迟；正在做的不推迟，可以放下
  const acts = o.done
    ? ""
    : `<span class="hacts">${btn("edit", "pencil", T.edit)}${running ? `<button class="btn sm ghost" data-ract="drop" title="${T.dropTip}">${T.putDown}</button>` : paused || isUndated(r) ? "" : btn("snooze", "alarm-clock", T.snooze)}${btn("del", "trash-2", T.del)}</span>`;
  const pauseButton = rec && !o.done && S.rMode === "cycle" && S.view === "reminders"
    ? `<button type="button" class="btn sm ${paused ? "" : "ghost"}" data-ract="toggle-pause" title="${paused ? "恢复提醒" : "暂停提醒"}">${paused ? "恢复" : "暂停"}</button>`
    : "";
  const time = o.done ? doneTime(r) : running ? runTag(r) : remTime(r, o.loose);
  // 点过「开始做」的，做完了写用了多久
  const used = o.done && r.used_sec ? `<span class="used num" title="${T.usedTip}">${I("timer")}${T.used(durText(r.used_sec))}</span>` : "";
  const finish = running ? `<button class="btn sm runok" data-chk="${r.id}" data-done="0">${I("check")}${T.markDone}</button>` : "";
  const dt = detailText(r.detail);
  const subs = subsLabel(r.detail);
  return `<div class="it${o.done ? " done" : ""}${running ? " run" : ""}${r.id === editingRid ? " sel" : ""}" data-rid="${r.id}">
    <button ${paused ? "disabled" : ""} class="task${r.urgent && !o.done ? " urg" : ""}${o.done ? " on" : ""}" data-chk="${r.id}" data-done="${o.done ? 1 : 0}" aria-label="${o.done ? T.undoDone : T.markDone}">${I("check")}</button>
    <span class="t">${esc(r.title)}${dt ? `<small>${esc(dt)}</small>` : ""}</span>${subs ? `<span class="subc num" title="${T.d.subs}">${I("square-check")}${subs}</span>` : ""}${icons}${tags}${used}${pauseButton}<span class="tm num${late ? " late" : ""}${running ? " runtm" : ""}">${time}</span>${finish}${acts}</div>`;
}

/** 正在做：「● 正在做 25 分钟」，每半分钟跟着走（tickRunning） */
const runTag = (r: Reminder) => `<span class="pulse"></span><span data-run="${esc(r.started_at ?? "")}">${T.running(durText(runMs(r) / 1000))}</span>`;
function tickRunning() {
  $$<HTMLElement>("[data-run]").forEach((el) => (el.textContent = T.running(durText(runMs({ started_at: el.dataset.run }) / 1000))));
}
setInterval(tickRunning, 30000);

/** 一组：组名（过点了是红的）、几条 */
function grp(title: string, rows: string, o: { n?: number; late?: boolean } = {}) {
  return `<div class="grp"><h5${o.late ? ' class="late"' : ""}>${o.late ? I("circle-alert") : ""}${esc(title)}${o.n ? ` · ${o.n}` : ""}</h5>${rows}</div>`;
}

/** 空白页：团子猫 + 一句话（关掉团子猫时只有字）。同一种空白页重画时猫不再重新动一遍 */
const played = new Set<string>();
function emptyHtml(mood: CatMood, title: string, sub = "", key: string = mood) {
  const play = mood === "sleep" || !played.has(key);
  played.add(key);
  const pic = mascotOn() ? `<span class="cat mascot${play ? " play" : ""}">${cat(mood)}</span>` : "";
  return `<div class="empty">${pic}<b>${title}</b>${sub ? `<span>${sub}</span>` : ""}</div>`;
}

/** 快捷框的快捷键，写成几个按键的样子 */
function flashKeys() {
  const hk = S.settings?.hk_flash;
  return hk ? hotkeyText(hk).split(" + ").map((k) => `<kbd>${esc(k)}</kbd>`).join(" + ") : "";
}

// ---------- 今天 ----------

function renderToday() {
  const now = new Date();
  const mascot = mascotOn();
  const { running, late, today, doneToday, tomorrow, undated } = todayData();
  const left = running.length + late.length + today.length;
  $("#greet").textContent = greeting(now.getHours());
  $("#today-sub").textContent = T.todaySub(dateCn(now), weekdayCn(now), left);
  capHint();

  // 今天：没做的和今天做完的放在一起，按时间排
  // 只有日期的排在最前面
  const todayRows = [...today.map((r) => ({ r, done: false, k: r.allday ? "" : timeOf(fireAt(r)) })), ...doneToday.map((r) => ({ r, done: true, k: doneTime(r) }))]
    .sort((a, b) => a.k.localeCompare(b.k))
    .map((x) => remRow(x.r, { done: x.done }))
    .join("");
  const tmDate = addDays(now, 1);
  const recent = S.notes.slice(0, 3);
  // 没定时间的：放几件，多的去待办页看
  const UNDATED_MAX = 5;
  const undatedGrp = undated.length
    ? grp(
        T.ui.rmUndated,
        undated.slice(0, UNDATED_MAX).map((r) => remRow(r)).join("") +
          (undated.length > UNDATED_MAX ? `<button class="more" data-goundated>${T.undatedMore(undated.length - UNDATED_MAX)}</button>` : ""),
        { n: undated.length },
      )
    : "";
  let html = running.length ? grp(T.runningH, running.map((r) => remRow(r)).join("")) : "";
  html += late.length ? grp(T.late, late.map((r) => remRow(r)).join(""), { late: true }) : "";
  if (left) {
    html += grp(T.today, todayRows);
    if (tomorrow.length) html += grp(T.tomorrowFull(dateCn(tmDate), weekdayCn(tmDate)), tomorrow.map((r) => remRow(r)).join(""));
    html += undatedGrp;
    html += `<div class="recent">${recent.length ? `${I("file-text", "s16")}${T.recent}${recent.map((n) => `<button data-open-note="${n.id}">${esc(n.title || T.blankNote)}</button>`).join("·")}` : ""}<button class="add" data-newnote>${I("plus", "s16")}${T.newNoteShort}</button></div>`;
  } else {
    const keys = flashKeys();
    html += doneToday.length
      ? emptyHtml("happy", T.allDone(mascot), T.allDoneSub(doneToday.length, mascot), "today-done")
      : emptyHtml("sleep", T.free(mascot), keys ? T.freeSub(keys, mascot) : "");
    if (doneToday.length) html += grp(T.today, todayRows);
    if (tomorrow.length || recent.length) {
      const notes = recent
        .map((n) => `<button class="nrow" data-open-note="${n.id}">${I("file-text", "s16")}<span><b>${esc(n.title || T.blankNote)}</b><small>${esc(plain(n.body).slice(0, 60))}</small></span></button>`)
        .join("");
      html += `<div class="two">${grp(T.tomorrow, tomorrow.map((r) => remRow(r)).join("") || `<p class="none">${T.tomorrowFree}</p>`)}${recent.length ? grp(T.recentTitle, notes) : ""}</div>`;
    }
    html += undatedGrp;
  }
  $("#today-list").innerHTML = html;
  renderFocus();
}

/** 侧栏的专注：开没开、怎么开的、攒了几条 */
function renderFocus() {
  const f = S.focus;
  $("#focus-sw").setAttribute("aria-checked", String(f.active));
  $("#focus-row").classList.toggle("on", f.active);
  $("#focus-desc").textContent = f.active ? T.focusOn(f.manual, f.held) : S.settings?.auto_focus ? T.focusAuto : "";
  $("#focus-row").title = T.focusTip;
}

async function toggleFocus() {
  if (S.focus.active && !S.focus.manual) return say(T.focusFull);
  S.focus = await api.setFocus(!S.focus.manual);
  renderFocus();
  say(S.focus.manual ? T.focusStarted : T.focusEnded);
}
$("#focus-sw").onclick = toggleFocus;
$("#focus-ico").onclick = toggleFocus;

// ---------- 手机发来的：今天页顶上，有东西才出现 ----------

function inboxRow(e: InboxEntry) {
  const isFile = (f: string) => !!S.atts.get(f) && !S.atts.get(f)!.mime.startsWith("image/");
  const imgs = e.images.filter((f) => !isFile(f));
  const files = e.images.filter(isFile);
  const pics = imgs.map((f) => `<img class="thumb" src="${esc(attachmentSrc(f))}" data-att="${esc(f)}" alt="" title="${T.seeImage}">`).join("");
  const fileBtns = files
    .map((f) => {
      const a = S.atts.get(f)!;
      return `<button class="ib-file" data-file="${esc(f)}" title="${T.openFile}">${I("paperclip", "s16")}<span>${esc(a.name || T.file)}</span><span class="fm">${a.only_on ? esc(attView(a, S.devices).away ?? "") : a.local ? "" : T.notHere}</span></button>`;
    })
    .join("");
  const what = e.text ? esc(e.text) : imgs.length ? T.images(imgs.length) : "";
  const parse = e.text && !e.images.length ? `<button class="btn sm" data-iact="parse">${T.tidyOne}</button>` : "";
  return `<div class="ib" data-ibx="${e.id}">${pics}<span class="t" title="${esc(e.text)}"><span class="tx">${what}</span>${fileBtns}<small>${esc(e.phone || T.phone)} · ${ago(e.sent_at ?? e.received_at)}</small></span>
    ${parse}<button class="btn sm ghost" data-iact="note">${T.toNote}</button><button class="btn sm ghost icon" data-iact="del" title="${T.del}" aria-label="${T.del}">${I("trash-2")}</button></div>`;
}

function renderInbox() {
  const box = $("#inbox");
  if (!S.inbox.length) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  const texts = S.inbox.filter((e) => e.text && !e.images.length);
  const shown = S.inboxOpen ? S.inbox : S.inbox.slice(0, INBOX_SHOW);
  const more = S.inbox.length - shown.length;
  box.hidden = false;
  box.innerHTML = `<h4>${I("smartphone", "s16")}${T.inboxTitle(S.inbox.length)}<span class="sp"></span>${texts.length > 1 ? `<button class="btn sm" data-iact="all">${T.tidyAll}</button>` : ""}</h4>
    ${shown.map(inboxRow).join("")}
    ${more > 0 ? `<button class="ib-more" data-iact="more">${T.moreInbox(more)}</button>` : S.inbox.length > INBOX_SHOW ? `<button class="ib-more" data-iact="less">${T.fold}</button>` : ""}`;
}

$("#inbox").addEventListener("click", async (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-iact]");
  if (!b) return;
  const act = b.dataset.iact;
  if (act === "more" || act === "less") {
    S.inboxOpen = act === "more";
    return renderInbox();
  }
  if (act === "all") {
    const list = S.inbox.filter((x) => x.text && !x.images.length);
    S.inboxParsing = list.map((x) => x.id);
    return startParse(list.map((x) => x.text).join("\n"));
  }
  const id = Number(b.closest<HTMLElement>("[data-ibx]")?.dataset.ibx);
  const entry = S.inbox.find((x) => x.id === id);
  if (!entry) return;
  switch (act) {
    case "parse":
      S.inboxParsing = [id];
      startParse(entry.text);
      break;
    case "note": {
      b.disabled = true;
      b.textContent = T.saving;
      try {
        const nid = await api.inboxToNote(id);
        await load();
        openNote(nid);
        say(T.savedToNote);
      } catch (err) {
        b.disabled = false;
        b.textContent = T.toNote;
        say(T.notSaved(errText(err)));
      }
      break;
    }
    case "del":
      if (!armed(b, T.sureDel)) return;
      await api.inboxDelete(id);
      say(T.deleted);
      break;
  }
});

/** 设置里开了「收到就自动整理」：手机发来的文字自动走一遍「整理一下」，结果仍然要确认 */
const autoTried = new Set<number>();
function autoOrganize() {
  if (!S.settings?.inbox_auto || S.parsing || S.parsed || cap.value.trim() || S.view !== "today") return;
  const e = S.inbox.find((x) => x.text && !x.images.length && !autoTried.has(x.id));
  if (!e) return;
  autoTried.add(e.id);
  S.inboxParsing = [e.id];
  startParse(e.text);
}

// ---------- 上手清单（需求-0.2 第 5.2 节）：今天页顶上一条虚线框，做过的变绿划掉；点一项看说明，✕ 关掉（「设置 → 关于」里找回） ----------

let checklist: Checklist | null = null;
/** 点开看说明的那一项 */
let onbOpen: ChecklistId | null = null;

function renderChecklist() {
  const box = $("#onb");
  const c = checklist;
  if (!c || c.hidden) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  const open = c.items.find((i) => i.id === onbOpen);
  const act = open && T.onb.act[open.id];
  box.hidden = false;
  box.innerHTML = `<div class="onb-prog"><b>${T.onb.prog(c.done, c.total)}</b><i class="prog"><i style="width:${Math.round((c.done / Math.max(1, c.total)) * 100)}%"></i></i></div>
    <div class="steps">${c.items.map((i) => `<button class="st${i.done ? " done" : ""}${i.id === onbOpen ? " on" : ""}" data-ck="${i.id}" aria-expanded="${i.id === onbOpen}">${i.done ? I("check") : ""}${T.onb.name[i.id]}</button>`).join("")}</div>
    <button class="btn sm ghost icon" data-ck="x" title="${T.onb.hide}" aria-label="${T.onb.hide}">${I("x")}</button>
    ${open ? `<div class="onb-more"><span>${T.onb.tip[open.id](hotkeyText(S.settings?.hk_flash ?? ""), hotkeyText(S.settings?.hk_qnote ?? ""))}</span>${act ? `<button class="btn sm" data-cka="${open.id}">${act}</button>` : ""}</div>` : ""}`;
}

$("#onb").addEventListener("click", async (e) => {
  const el = e.target as HTMLElement;
  const a = el.closest<HTMLElement>("[data-cka]")?.dataset.cka as ChecklistId | undefined;
  if (a) return void checklistAct(a).catch((err) => say(errText(err)));
  const ck = el.closest<HTMLElement>("[data-ck]")?.dataset.ck;
  if (!ck) return;
  if (ck === "x") {
    checklist = await api.checklistHide(true).catch(() => checklist);
    say(T.onb.hidden);
  } else onbOpen = onbOpen === ck ? null : (ck as ChecklistId);
  renderChecklist();
});

/** 说明后面的按钮：试一下、去设置 */
async function checklistAct(id: ChecklistId) {
  switch (id) {
    case "flash":
    case "launch":
      return api.openWindow("flash");
    case "card":
      await api.saveReminder(newReminder({ title: T.onb.cardTitle, due_at: fmtDT(new Date(Date.now() + 60000)) }));
      return say(T.onb.cardSet);
    case "note":
      return newNoteHere();
    // 去设置：直接跳到那一行
    case "selection":
      return openSettings("general", "flash_selection");
    case "sync":
      return openSettings("sync", "way");
    case "ai":
      return openSettings("ai", "ai_key");
  }
}

// ---------- 随手记 ----------

const cap = $<HTMLTextAreaElement>("#cap");

/** 随手记里粘的截图（需求-1.x 第 47.2 节）：和快捷框一样最多 4 张，同一张不重复；记下来时跟着这句话挂在待办上（只记成笔记的放进笔记） */
const CAP_PICS = 4;
const capPics: { pic: Pic; url: string }[] = [];
function renderCapPics() {
  const box = $("#cap-pics");
  box.hidden = !capPics.length;
  box.innerHTML = capPics.map((p, i) => `<span class="dpic"><img src="${p.url}" alt=""><button type="button" data-cpdel="${i}" title="${T.del}" aria-label="${T.del}">${I("x")}</button></span>`).join("") + (capPics.length ? `<span class="fhelp">${T.capPicHint}</span>` : "");
}
function clearCapPics() {
  capPics.splice(0).forEach((p) => URL.revokeObjectURL(p.url));
  renderCapPics();
}
async function addCapPics(files: File[]) {
  for (const f of files.filter((x) => x.type.startsWith("image/"))) {
    if (capPics.length >= CAP_PICS) return say(T.capPicFull(CAP_PICS));
    const bytes = new Uint8Array(await f.arrayBuffer());
    if (capPics.some((p) => picKey(p.pic.bytes) === picKey(bytes))) {
      say(T.d.picSame);
      continue;
    }
    capPics.push({ pic: { bytes, mime: f.type, name: f.name || T.d.picName }, url: URL.createObjectURL(f) });
  }
  renderCapPics();
}
// 剪贴板里有文字时照常粘文字（Word、网页复制的文字常常还带着一张图片版）
cap.addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files ?? [])];
  if (!files.some((f) => f.type.startsWith("image/")) || e.clipboardData?.getData("text/plain").trim()) return;
  e.preventDefault();
  void addCapPics(files);
});
$("#cap-pics").addEventListener("click", (e) => {
  const d = (e.target as HTMLElement).closest<HTMLElement>("[data-cpdel]");
  if (!d) return;
  const [p] = capPics.splice(Number(d.dataset.cpdel), 1);
  if (p) URL.revokeObjectURL(p.url);
  renderCapPics();
});

/** 输入框跟着内容变高（最多 6 行） */
function fitCap() {
  cap.style.height = "auto";
  cap.style.height = `${Math.min(cap.scrollHeight, 132)}px`;
}

/** 输入框右边的按键提示 */
function capHint() {
  const hint = $("#cap-hint");
  hint.innerHTML = `<kbd>Enter</kbd>${T.capLook}<kbd>Ctrl Enter</kbd>${T.capSave}`;
  hint.title = T.capTip(!!S.settings?.ai_key, S.settings?.hk_flash ? hotkeyText(S.settings.hk_flash) : "");
}

function startParse(text: string) {
  cap.value = text;
  S.parsed = null;
  fitCap();
  $('.pg[data-view="today"] .vb').scrollTop = 0;
  void runParse();
}

async function runParse() {
  const text = cap.value.trim();
  // 只粘了图、没写字：直接存成一条笔记（和快捷框一样）
  if (!text && capPics.length) return saveNow();
  if (!text) return cap.focus();
  if (S.parsing) return;
  S.parsing = true;
  const box = $("#parse");
  box.hidden = false;
  box.innerHTML = `<div class="pp-h"><span class="spin"></span>${S.settings?.ai_key ? T.aiThinking : T.thinking}</div>`;
  S.parsed = null;
  try {
    const result = await smartParse(text, !!S.settings?.ai_key, undefined, S.devices);
    // 等 AI 返回时，用户可能已经重写了原句。
    if (cap.value.trim() === text) S.parsed = result;
  } catch (err) {
    say(errText(err));
  } finally {
    S.parsing = false;
    renderParse();
  }
}

/** Ctrl + 回车：不看预览，直接记下来 */
async function saveNow() {
  if (S.parsing) return;
  if (S.parsed) return saveParsedItems();
  const text = cap.value.trim();
  if (!text && capPics.length) {
    S.parsed = { items: [], source: "local" };
    return saveParsedItems();
  }
  if (!text) return;
  S.parsing = true;
  try {
    const result = await smartParse(text, !!S.settings?.ai_key, undefined, S.devices);
    if (cap.value.trim() !== text) return;
    S.parsed = result;
  } catch (err) {
    return say(errText(err));
  } finally {
    S.parsing = false;
  }
  await saveParsedItems();
}

function renderParse() {
  const box = $("#parse");
  const p = S.parsed;
  if (!p || !p.items.length) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  const n = p.items.length;
  const head = p.source === "ai" ? T.parsedAi(n) : p.error ? `<span class="warn">${esc(p.error)}</span>${T.parsedFallback(n)}` : T.parsedLocal(n);
  const hasRem = p.items.some((i) => i.type === "reminder");
  box.hidden = false;
  box.innerHTML = `
    <div class="pp-h">${I("sparkles", "s16")}<span>${head}</span></div>
    ${p.items.map((it, i) => parsedRow(it, i, hasRem)).join("")}
    <div class="pp-f"><button class="btn ghost" data-p="cancel">${T.cancel}</button><button class="btn pri" data-p="save">${T.saveAll}</button></div>`;
}

function parsedRow(it: ParsedItem, i: number, hasRem: boolean) {
  const btns = `<span class="pa"><button class="btn sm ghost icon" data-p="edit" data-i="${i}" title="${T.edit}" aria-label="${T.edit}">${I("pencil")}</button><button class="btn sm ghost icon" data-p="drop" data-i="${i}" title="${T.drop}" aria-label="${T.drop}">${I("x")}</button></span>`;
  if (it.type === "reminder") {
    const tags = [
      isRecurring(it.repeat) ? `<span class="tag" style="--c:var(--tc-purple)">${I("repeat")}${repeatLabel(it.repeat, it.due)}</span>` : "",
      it.urgent ? `<span class="tag" style="--c:var(--danger)">${I("zap")}${T.urgent}</span>` : "",
      it.only_on.length ? `<span class="tag" style="--c:var(--tc-gray)">${I("monitor")}${esc(onlyOnLabel(it.only_on))}</span>` : "",
      tagHtml(it.tag),
    ].join("");
    const problem = inputProblem([it]);
    const when = problem ? `<span class="warn">${esc(problem)}</span>` : it.due === NO_DATE ? T.undatedAt : it.allday ? T.dayAt(remWhen({ due_at: it.due, snoozed_until: null, allday: true })) : T.remindAt(fullWhen(it.due));
    return `<div class="pp-row">${I(it.due === NO_DATE ? "circle-check" : "bell", "s16")}<span class="t"><b>${esc(it.title)}</b><small>${when}${it.detail ? " · " + esc(it.detail) : ""}${it.guess ? ` · <span class="warn">${esc(it.guess)}</span>` : ""}</small></span>${tags}${btns}</div>`;
  }
  const body = plain(it.body);
  return `<div class="pp-row">${I("file-text", "s16")}<span class="t"><b>${esc(it.title)}</b><small>${esc(body.length > 60 ? body.slice(0, 60) + "…" : body)}${it.link && hasRem ? T.linkAbove : ""}</small></span>${noteCatHtml(it.tag)}${btns}</div>`;
}

async function saveParsedItems(btn?: HTMLButtonElement) {
  const items = S.parsed?.items ?? [];
  if (!items.length && !capPics.length) return;
  const problem = inputProblem(items);
  if (problem) {
    renderParse();
    return say(problem);
  }
  const rem = items.filter((x) => x.type === "reminder").length;
  try {
    if (btn) btn.disabled = true;
    const saved = await saveParsed(items);
    if (capPics.length) await attachPics(saved, cap.value.trim() || T.d.picName, capPics.map((p) => p.pic));
    clearCapPics();
    for (const id of S.inboxParsing) await api.inboxDone(id).catch(() => {});
    S.inboxParsing = [];
    S.parsed = null;
    cap.value = "";
    fitCap();
    renderParse();
    say(T.savedItems(rem, Math.max(items.length - rem, rem ? 0 : 1)));
  } catch (err) {
    if (btn) btn.disabled = false;
    say(T.notSaved(errText(err)));
  }
}

$("#parse").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-p]");
  if (!b || !S.parsed) return;
  const i = Number(b.dataset.i);
  const items = S.parsed.items;
  switch (b.dataset.p) {
    case "cancel":
      S.parsed = null;
      S.inboxParsing = [];
      renderParse();
      break;
    case "drop":
      items.splice(i, 1);
      renderParse();
      break;
    case "edit": {
      const it = items[i];
      if (it.type === "reminder") {
        openEditor(
          parsedReminder(it),
          {
            guess: it.guess,
            draft: (r, guess) => {
              items[i] = { type: "reminder", title: r.title, detail: r.detail, tag: r.tag, due: r.due_at, repeat: r.repeat, urgent: r.urgent, only_on: r.only_on, guess, allday: !!r.allday };
              renderParse();
            },
          },
        );
      } else {
        openNoteDraft(it, (n) => {
          items[i] = n;
          renderParse();
        });
      }
      break;
    }
    case "save":
      void saveParsedItems(b);
      break;
  }
});

// 回车先看看理解成什么，Ctrl + 回车直接记下来，Shift + 回车换行（输入法正在选字时的回车不算）
cap.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  if (e.ctrlKey) void saveNow();
  else void runParse();
});
cap.addEventListener("input", () => {
  fitCap();
  if (S.parsed) {
    S.parsed = null;
    renderParse();
  }
});
$("#manual").onclick = () => {
  if (S.parsing) return;
  const t = cap.value.trim();
  // 多条和笔记仍交给批量预览。只有图片也可先补上标题和时间，点保存后才写入。
  const parsed = t ? (S.parsed?.items ?? parseLocal(t, new Date(), S.devices)) : [];
  if (parsed.length > 1 || parsed[0]?.type === "note") {
    if (S.parsed) return renderParse();
    return void runParse();
  }
  const item = parsed[0];
  if (item?.invalid) return say(item.invalid);
  openEditor(item ? parsedReminder(item) : newReminder({ due_at: NO_DATE }), {
    guess: item?.guess,
    pics: capPics.map(p => p.pic),
    afterSave: () => {
      clearCapPics();
      for (const id of S.inboxParsing) void api.inboxDone(id).catch(() => {});
      S.inboxParsing = [];
      S.parsed = null;
      renderParse();
      cap.value = "";
      fitCap();
    },
  });
};
$("#new-rem").onclick = () => {
  const r = newReminder({ tag: S.rTag });
  if (S.rMode === "cycle") r.repeat.kind = "daily";
  else r.due_at = NO_DATE;
  openEditor(r);
};

// ---------- 改提醒、新建提醒：从右边滑出的抽屉 ----------

const drawer = $<HTMLFormElement>("#drawer");
const ddim = $("#ddim");
let drawerClose: (() => void) | null = null;
let refreshEditor: (() => void) | undefined;
let drawerDraft: ReturnType<typeof trackDrawerDraft> | undefined;
// 抽屉里的点击由抽屉自己管（点过的按钮可能已经随抽屉关掉被拿走了），不再往外传
drawer.addEventListener("click", (e) => e.stopPropagation());

/** 外部导航和主窗内换抽屉都先检查。不能用 drawerClose，它可能只从「一句话填写」返回。 */
function leaveDrawer() {
  if (drawer.inert || drawerDraft?.changed()) {
    say(drawer.inert ? T.saving : T.d.unsaved);
    return false;
  }
  if (!drawer.hidden) hideDrawer();
  return true;
}

function showDrawer(html: string, rid = 0) {
  if (!leaveDrawer()) return false;
  closeMenu();
  editingRid = rid;
  if (rid) $$(`.it[data-rid="${rid}"]`).forEach((x) => x.classList.add("sel"));
  drawer.innerHTML = html;
  drawer.hidden = false;
  ddim.hidden = false;
  drawer.classList.remove("in");
  void drawer.offsetWidth;
  drawer.classList.add("in");
  const focus = drawer.querySelector<HTMLElement>("#ed-title, .db:not([hidden]) input, .db:not([hidden]) textarea");
  setTimeout(() => focus?.focus(), 30);
  return true;
}

function hideDrawer() {
  drawerDraft?.release?.();
  drawerDraft = undefined;
  refreshEditor = undefined;
  drawer.hidden = true;
  ddim.hidden = true;
  drawer.innerHTML = "";
  drawer.onsubmit = null;
  drawer.onclick = null;
  drawer.onpaste = null;
  drawerClose = null;
  editingRid = 0;
  $$(".it.sel").forEach((x) => x.classList.remove("sel"));
}
ddim.onclick = () => drawerClose?.();

/** 只能选一个的小胶囊：再点一次取消 */
function pickOne(box: HTMLElement, b: HTMLElement) {
  const on = b.getAttribute("aria-pressed") !== "true";
  $$("[aria-pressed]", box).forEach((c) => c.setAttribute("aria-pressed", "false"));
  b.setAttribute("aria-pressed", String(on));
}

const catChips = (list: { id: string; name: string; color: string }[], sel: Tag | null) =>
  list.map((t) => `<button type="button" class="chipsel" data-tag="${esc(t.id)}" style="${tagColor(t.color)}" aria-pressed="${sel === t.id}"><span class="sq"></span>${esc(t.name)}</button>`).join("");

/** 抽屉里分类那一排最后的「＋ 新分类」：加好就选上（需求-1.x 第 41 节） */
function newCatChip(box: HTMLElement, btn: HTMLElement, field: CatField) {
  openCatInput(
    btn,
    field,
    (t) => {
      (field === "tags" ? setTags : setNoteCats)([...(field === "tags" ? tagList() : noteCatList()).filter((x) => x.id !== t.id), t]);
      $$("[data-tag]", box).forEach((c) => c.setAttribute("aria-pressed", "false"));
      const had = box.querySelector<HTMLElement>(`[data-tag="${CSS.escape(t.id)}"]`);
      if (had) had.setAttribute("aria-pressed", "true");
      else box.querySelector("[data-newcat]")!.insertAdjacentHTML("beforebegin", catChips([t], t.id));
    },
    (msg) => say(msg),
  );
}

// ---------- 抽屉里的子项（需求-1.x 第 42.1 节） ----------

const subRow = (s: Sub) =>
  `<div class="sub"><button type="button" class="task${s.done ? " on" : ""}" data-subchk aria-pressed="${s.done}" aria-label="${s.done ? T.undoDone : T.markDone}">${I("check")}</button><input class="subt${s.done ? " on" : ""}" value="${esc(s.text)}" aria-label="${T.d.subs}"><button type="button" class="btn sm ghost icon" data-subdel title="${T.del}" aria-label="${T.del}">${I("x")}</button></div>`;

/** 抽屉里现在的子项；下面「加一项」里打了没按回车的也算 */
function readSubs(): Sub[] {
  const subs = $$<HTMLElement>("#ed-subs .sub").map((x) => ({ text: x.querySelector<HTMLInputElement>(".subt")!.value, done: x.querySelector("[data-subchk]")!.getAttribute("aria-pressed") === "true" }));
  const add = $<HTMLInputElement>("#ed-subadd").value.trim();
  return add ? [...subs, { text: add, done: false }] : subs;
}

/** 加一项（回车接着加）、勾、删；一项删空了按退格删掉这一项 */
function bindSubs() {
  const box = $("#ed-subs");
  const add = $<HTMLInputElement>("#ed-subadd");
  const count = () => ($("#ed-subn").textContent = subsLabel(joinSubs("", readSubs())));
  count();
  add.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    // 抽屉是个表单：回车不保存，加一项
    e.preventDefault();
    if (!add.value.trim()) return;
    box.insertAdjacentHTML("beforeend", subRow({ text: add.value.trim(), done: false }));
    add.value = "";
    count();
  });
  box.addEventListener("keydown", (e) => {
    const inp = e.target as HTMLInputElement;
    if (!inp.classList.contains("subt") || e.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      add.focus();
    } else if (e.key === "Backspace" && !inp.value) {
      e.preventDefault();
      const row = inp.closest(".sub")!;
      const prev = row.previousElementSibling?.querySelector<HTMLInputElement>(".subt");
      row.remove();
      (prev ?? add).focus();
      count();
    }
  });
  box.addEventListener("click", (e) => {
    const el = e.target as HTMLElement;
    const chk = el.closest<HTMLElement>("[data-subchk]");
    if (chk) {
      const on = chk.getAttribute("aria-pressed") !== "true";
      chk.setAttribute("aria-pressed", String(on));
      chk.classList.toggle("on", on);
      chk.setAttribute("aria-label", on ? T.undoDone : T.markDone);
      chk.nextElementSibling!.classList.toggle("on", on);
    } else if (el.closest("[data-subdel]")) el.closest(".sub")!.remove();
    else return;
    count();
  });
  box.addEventListener("input", count);
}

/** draft：改随手记整理出来的草稿，只回传结果不存；afterSave：真正存好后 */
function openEditor(r: Reminder, o: { draft?: (r: Reminder, guess: string) => void; guess?: string; pics?: Pic[]; afterSave?: (saved: Reminder) => void } = {}) {
  const note = r.id ? linkedNote(r) : undefined;
  const devs = S.devices.length > 1 || (portable && !!r.only_on.length);
  let devicesChanged = false;
  let onlyOn = r.only_on;
  /** 备注里的文字和子项分开改（需求-1.x 第 42.1 节） */
  const parts = splitSubs(r.detail);
  /** 新选、粘贴的图片。保存和转笔记共用一份，等读完文件再提交。 */
  const dpics: { pic: Pic; url: string }[] = [];
  const hadPics = remPics(r);
  /** 点了 × 的已有图片：存的时候去掉 */
  const dropPics: string[] = [];
  const savePics = async (saved: Reminder) => {
    const removed = new Set(dropPics);
    for (const { pic } of dpics) {
      if (!pic.bytes.length) continue;
      // 删除后又粘回同一张，后台去重会返回原文件名，这一张就要保留。
      const file = await api.addReminderPic(pic.bytes, pic.mime, saved.uid, pic.name);
      removed.delete(file);
    }
    return [...removed];
  };
  const releasePics = () => dpics.forEach((p) => p.url && URL.revokeObjectURL(p.url));
  if (!showDrawer(`
    <div class="dh"><b></b>${sentenceButton}<button type="button" class="btn sm ghost icon" data-dclose title="${T.close}" aria-label="${T.close}">${I("x")}</button></div>
    ${sentencePanel}
    <fieldset class="db" id="ed-body">
      <label class="fl"><span>${T.d.what}</span><input class="field big" id="ed-title" value="${esc(r.title)}" placeholder="${T.d.whatPh}"></label>
      <div id="ed-schedule"></div>
      <label class="fl"><span>${T.d.detail}</span><textarea class="field" id="ed-detail" rows="2" placeholder="${T.d.detailPh}">${esc(parts.text)}</textarea></label>
      <div class="fl"><span>${T.d.subs}<em class="subn num" id="ed-subn"></em></span><div class="subs" id="ed-subs">${parts.subs.map(subRow).join("")}</div><input class="field subadd" id="ed-subadd" placeholder="${T.d.subAddPh}" autocomplete="off"></div>
      ${o.draft ? "" : `<div class="fl"><span>${T.d.pics}</span><div class="dpics" id="ed-pics">${hadPics.map((f) => `<span class="dpic"><img src="${attachmentSrc(f)}" alt="" data-att="${esc(f)}"><button type="button" data-haddel="${esc(f)}" title="${T.del}" aria-label="${T.del}">${I("x")}</button></span>`).join("")}</div><div class="rowf"><button type="button" class="chipsel" id="ed-addpic">${I("image")}${T.d.addPic}</button><span class="fhelp">${T.d.picHint}</span></div><input type="file" id="ed-picfile" accept="image/*" multiple hidden></div>`}
      <div class="fl"><span>${T.d.cat}</span><div class="rowf" id="ed-tags">${catChips(tagList(), r.tag)}${newCatButton("chipsel")}</div></div>
      <div class="swrow"><div>${T.urgent}<small>${T.d.urgentSub}</small></div><button type="button" class="tog" role="switch" id="ed-urgent" aria-checked="${r.urgent}" aria-label="${T.urgent}"></button></div>
      ${devs ? `<div class="fl"><span>${T.d.where}</span><div class="rowf" id="ed-devs"><button type="button" class="chipsel" data-dev="" aria-pressed="${!r.only_on.length}">${T.d.everyPc}</button>${S.devices.map((d) => `<button type="button" class="chipsel" data-dev="${esc(d.uid)}" aria-pressed="${r.only_on.includes(d.uid)}">${esc(d.name)}${d.me && !portable ? T.d.thisPc : ""}</button>`).join("")}</div></div>` : ""}
      ${note ? `<div class="fl"><span>${T.d.note}</span><button type="button" class="field linkn" data-open-note="${note.id}">${I("notebook-pen", "s16")}<span>${esc(note.title || T.blankNote)}</span></button></div>` : ""}
      <p class="fhelp err" role="alert" id="ed-err"></p>
    </fieldset>
    <div class="df">${r.id && !o.draft ? `<button type="button" class="btn ghost danger icon" id="ed-del" title="${T.del}" aria-label="${T.del}">${I("trash-2")}</button>` : ""}${r.id && !o.draft && !r.note_uid ? `<button type="button" class="btn ghost" id="ed-tonote" title="${T.d.toNoteTip}">${I("notebook-pen")}${T.d.toNote}</button>` : ""}<span class="sp"></span><button type="button" class="btn" data-dclose>${T.cancel}</button><button type="submit" id="ed-submit" class="btn pri"></button></div>`, r.id)) return;

  const schedule = mountReminderTime(drawer, r, S.devices, !!o.draft, (item) => {
    if (item.title) {
      const title = $<HTMLInputElement>("#ed-title");
      title.value = item.title;
      title.setCustomValidity("");
    }
    // 一句话只补充识别到的字段，不清空已经填好的备注、子项或设备限制。
    const detail = $<HTMLTextAreaElement>("#ed-detail");
    if (item.detail && !detail.value.split("\n").includes(item.detail))
      detail.value = [detail.value, item.detail].filter(Boolean).join("\n");
    if (item.urgent) $("#ed-urgent").setAttribute("aria-checked", "true");
    if (item.tag && !$('#ed-tags [data-tag][aria-pressed="true"]'))
      $$("#ed-tags [data-tag]").find(b => b.dataset.tag === item.tag)?.setAttribute("aria-pressed", "true");
    if (item.only_on.length) {
      devicesChanged = false;
      onlyOn = item.only_on;
      $$("#ed-devs [data-dev]").forEach(b => b.setAttribute("aria-pressed", String(onlyOn.includes(b.dataset.dev!))));
    }
    $("#ed-err").textContent = "";
  }, o.guess);
  refreshEditor = schedule.refresh;
  bindSubs();
  const readFields = () => ({
    title: $<HTMLInputElement>("#ed-title").value,
    detail: $<HTMLTextAreaElement>("#ed-detail").value,
    subs: readSubs(),
    tag: ($<HTMLElement>('#ed-tags [data-tag][aria-pressed="true"]')?.dataset.tag as Tag) ?? null,
    urgent: $("#ed-urgent").getAttribute("aria-checked") === "true",
    // 只有一台电脑时不显示这一栏，保持原样
    only_on: devicesChanged ? $$("#ed-devs [data-dev]").filter((c) => c.dataset.dev && c.getAttribute("aria-pressed") === "true").map((c) => c.dataset.dev!) : onlyOn,
  });
  // 加图片：点按钮选，或者直接粘贴截图
  const picBox = drawer.querySelector<HTMLElement>("#ed-pics");
  const appendPic = (pic: Pic, file: Blob) => {
    if (!picBox?.isConnected) return;
    if (dpics.some((p) => p.pic.bytes.length === pic.bytes.length && picKey(p.pic.bytes) === picKey(pic.bytes))) return say(T.d.picSame);
    const url = URL.createObjectURL(file);
    dpics.push({ pic, url });
    picBox.insertAdjacentHTML("beforeend", `<span class="dpic"><img src="${url}" alt=""><button type="button" data-picdel="${dpics.length - 1}" title="${T.del}" aria-label="${T.del}">${I("x")}</button></span>`);
  };
  // 随手记带来的图已经读好，和预填文字一起作为初值。快照只比较预览地址，不复制图片内容。
  for (const p of o.pics?.slice(0, 8) ?? []) appendPic(p, new Blob([new Uint8Array(p.bytes)], { type: p.mime }));
  const draft = trackDrawerDraft(() => ({
    ...readFields(), time: schedule.snapshot(), category: drawer.querySelector<HTMLInputElement>(".catin")?.value || "",
    pics: dpics.map(p => p.url).filter(Boolean), dropPics,
  }), releasePics);
  drawerDraft = draft;
  const addPics = (files: File[]) => draft.addPics(async () => {
    for (const f of files.filter((x) => x.type.startsWith("image/")).slice(0, 8 - dpics.filter((p) => p.url).length)) {
      if (!picBox?.isConnected) return;
      const bytes = new Uint8Array(await f.arrayBuffer());
      appendPic({ bytes, mime: f.type, name: f.name || T.d.picName }, f);
    }
  }).catch((e) => {
    if (picBox?.isConnected) $("#ed-err").textContent = errText(e);
  });
  const picFile = drawer.querySelector<HTMLInputElement>("#ed-picfile");
  if (picFile) picFile.onchange = () => void addPics([...(picFile.files ?? [])]).then(() => (picFile.value = ""));
  if (!o.draft)
    drawer.onpaste = (e) => {
      if ((e.target as HTMLElement).closest("#ed-sentence")) return;
      const files = [...(e.clipboardData?.files ?? [])];
      // 剪贴板里有文字就照常粘文字（Word、网页复制的文字常常还带着一张图片版）
      if (!files.some((x) => x.type.startsWith("image/")) || e.clipboardData?.getData("text/plain").trim()) return;
      e.preventDefault();
      void addPics(files);
    };

  drawer.onclick = async (e) => {
    const el = e.target as HTMLElement;
    if (el.closest("[data-dclose]")) return drawerClose?.();
    const tg = el.closest<HTMLElement>("#ed-tags [data-tag]");
    if (tg) return pickOne($("#ed-tags"), tg);
    const nc = el.closest<HTMLElement>("#ed-tags [data-newcat]");
    if (nc) return newCatChip($("#ed-tags"), nc, "tags");
    const dev = el.closest<HTMLElement>("[data-dev]");
    if (dev) {
      devicesChanged = true;
      // 「每台都提醒」和具体哪几台只能选一边
      const all = $('#ed-devs [data-dev=""]');
      if (!dev.dataset.dev) $$("#ed-devs [data-dev]").forEach((c) => c.setAttribute("aria-pressed", String(c === all)));
      else {
        dev.setAttribute("aria-pressed", String(dev.getAttribute("aria-pressed") !== "true"));
        const any = $$("#ed-devs [data-dev]").some((c) => c.dataset.dev && c.getAttribute("aria-pressed") === "true");
        all.setAttribute("aria-pressed", String(!any));
      }
      return;
    }
    if (el.closest("#ed-addpic")) return drawer.querySelector<HTMLInputElement>("#ed-picfile")?.click();
    const hd = el.closest<HTMLElement>("[data-haddel]");
    if (hd) {
      dropPics.push(hd.dataset.haddel!);
      hd.closest(".dpic")?.remove();
      return;
    }
    const big = el.closest<HTMLElement>("#ed-pics img[data-att]");
    if (big) return lightboxFrom(big, say);
    const pd = el.closest<HTMLElement>("[data-picdel]");
    if (pd) {
      // 删掉的位置留空，不打乱后面的序号
      const i = Number(pd.dataset.picdel);
      URL.revokeObjectURL(dpics[i]?.url ?? "");
      dpics[i] = { pic: { bytes: new Uint8Array(), mime: "", name: "" }, url: "" };
      pd.closest(".dpic")?.remove();
      return;
    }
    const sw = el.closest<HTMLElement>("#ed-urgent");
    if (sw) return sw.setAttribute("aria-checked", String(sw.getAttribute("aria-checked") !== "true"));
    const on = el.closest<HTMLElement>("[data-open-note]");
    if (on) {
      if (!leaveDrawer()) return;
      return openNote(Number(on.dataset.openNote));
    }
    if (el.closest("#ed-del")) {
      hideDrawer();
      await deleteReminder(r.id);
    }
    if (el.closest("#ed-tonote")) {
      // 抽屉里改了还没存的也带过去
      const title = $<HTMLInputElement>("#ed-title").value.trim() || r.title;
      const body = joinSubs($<HTMLTextAreaElement>("#ed-detail").value, readSubs());
      drawer.inert = true;
      try {
        await draft.readingPics;
        const additions = [];
        for (const { pic } of dpics) {
          if (!pic.bytes.length) continue;
          const token = await api.addReminderPic(pic.bytes, pic.mime, r.uid, pic.name, true);
          additions.push({ token, mime: pic.mime, name: pic.name });
        }
        await reminderToNote(r, title, body, dropPics, additions, hideDrawer);
      } catch (ex) {
        $("#ed-err").textContent = errText(ex);
      } finally {
        drawer.inert = false;
      }
    }
  };

  drawer.onsubmit = async (e) => {
    e.preventDefault();
    if (drawer.inert) return;
    const err = $("#ed-err");
    const time = schedule.read();
    if (!time) return;
    const { title: rawTitle, detail, subs, ...fields } = readFields();
    const title = rawTitle.trim();
    if (!title) {
      const field = $<HTMLInputElement>("#ed-title");
      field.setCustomValidity(T.d.needTitle);
      field.reportValidity();
      field.oninput = () => field.setCustomValidity("");
      return;
    }
    const out: Reminder = {
      ...r,
      ...fields,
      title,
      detail: joinSubs(detail, subs),
      due_at: time.due_at, vague: time.vague, allday: time.allday, repeat: time.repeat,
    };
    if (o.draft) {
      o.draft(out, time.guess);
      hideDrawer();
      return;
    }
    try {
      drawer.inert = true;
      await draft.readingPics;
      const saved = await api.saveReminder(out);
      for (const f of await savePics(saved)) await api.dropReminderPic(f);
      hideDrawer();
      o.afterSave?.(saved);
      say(savedSay(saved));
    } catch (ex) {
      err.textContent = errText(ex);
    } finally {
      drawer.inert = false;
    }
  };
  drawerClose = () => {
    if (drawer.inert || schedule.back()) return;
    hideDrawer();
  };
}

/** 改随手记整理出来的一条笔记（还没存） */
function openNoteDraft(it: Extract<ParsedItem, { type: "note" }>, done: (n: Extract<ParsedItem, { type: "note" }>) => void) {
  if (!showDrawer(`
    <div class="dh"><b>${T.d.noteTitle}</b><button type="button" class="btn sm ghost icon" data-dclose title="${T.close}" aria-label="${T.close}">${I("x")}</button></div>
    <div class="db">
      <label class="fl"><span>${T.d.title}</span><input class="field big" id="nd-title" value="${esc(it.title)}"></label>
      <label class="fl"><span>${T.d.body}</span><textarea class="field" id="nd-body" rows="10">${esc(it.body)}</textarea></label>
      <div class="fl"><span>${T.d.cat}</span><div class="rowf" id="nd-tags">${catChips(noteCatList().map((c) => ({ ...c, name: noteCatPath(c.id) })), it.tag)}${newCatButton("chipsel")}</div></div>
    </div>
    <div class="df"><span class="sp"></span><button type="button" class="btn" data-dclose>${T.cancel}</button><button type="submit" class="btn pri">${T.d.done}</button></div>`)) return;
  const readFields = () => ({
    title: $<HTMLInputElement>("#nd-title").value,
    body: $<HTMLTextAreaElement>("#nd-body").value,
    tag: ($<HTMLElement>('#nd-tags [data-tag][aria-pressed="true"]')?.dataset.tag as Tag) ?? null,
  });
  drawerDraft = trackDrawerDraft(() => ({ ...readFields(), category: drawer.querySelector<HTMLInputElement>(".catin")?.value || "" }));
  drawer.onclick = (e) => {
    const el = e.target as HTMLElement;
    if (el.closest("[data-dclose]")) return hideDrawer();
    const tg = el.closest<HTMLElement>("#nd-tags [data-tag]");
    if (tg) pickOne($("#nd-tags"), tg);
    const nc = el.closest<HTMLElement>("#nd-tags [data-newcat]");
    if (nc) newCatChip($("#nd-tags"), nc, "note_cats");
  };
  drawer.onsubmit = (e) => {
    e.preventDefault();
    const fields = readFields();
    done({ ...it, ...fields, title: fields.title.trim() || it.title });
    hideDrawer();
  };
  drawerClose = hideDrawer;
}

// ---------- 点一行先看详情（需求-1.x 第 47.2 节）：子项能直接勾，图片点了看大图；编辑、双击、行上的笔才进编辑 ----------

function openViewer(r: Reminder) {
  const parts = splitSubs(r.detail);
  const undated = isUndated(r);
  const pics = remPics(r);
  const note = linkedNote(r);
  const rec = isRecurring(r.repeat);
  const t = r.tag ? tagList().find((x) => x.id === r.tag) : null;
  const meta = [
    `<div>${I(undated ? "circle-dashed" : "clock")}<span>${esc(undated ? T.v.undated : r.done ? doneTime(r) : isPaused(r) ? "已暂停 · 恢复后按原规则提醒" : fullWhen(fireAt(r)))}</span></div>`,
    rec ? `<div>${I("repeat")}<span>${esc(repeatLabel(r.repeat, r.due_at))}</span></div>` : "",
    `<div>${I("tag")}${t ? `<span class="tag" style="${tagColor(t.color)}">${esc(t.name)}</span>` : `<span>${T.v.noCat}</span>`}</div>`,
    r.only_on.length ? `<div>${I("monitor")}<span>${esc(onlyOnLabel(r.only_on))}</span></div>` : "",
    r.done && r.used_sec ? `<div>${I("timer")}<span>${esc(T.used(durText(r.used_sec)))}</span></div>` : "",
  ].join("");
  const doneN = parts.subs.filter((s) => s.done).length;
  const subs = parts.subs.length
    ? `<div class="vs">${I("list-checks")}${T.v.subs(doneN, parts.subs.length)}</div>${parts.subs.map((s, i) => `<button type="button" class="vsub${s.done ? " on" : ""}" data-vsub="${i}"><span class="bx">${I("check")}</span><span>${esc(s.text)}</span></button>`).join("")}`
    : "";
  const picsHtml = pics.length ? `<div class="vs">${I("image")}${T.v.pics(pics.length)}</div><div class="vpics">${pics.map((f) => `<img src="${attachmentSrc(f)}" alt="" data-att="${esc(f)}">`).join("")}</div>` : "";
  if (!showDrawer(`
    <div class="dh"><b>${undated ? T.v.titleUndated : T.v.title}</b><button type="button" class="btn sm" id="vw-edit">${I("pencil")}${T.v.edit}</button><button type="button" class="btn sm ghost icon" data-dclose title="${T.close}" aria-label="${T.close}">${I("x")}</button></div>
    <div class="db view">
      <div class="vt"><button type="button" class="task${r.urgent && !r.done ? " urg" : ""}${r.done ? " on" : ""}" id="vw-chk" aria-label="${r.done ? T.undoDone : T.markDone}">${I("check")}</button><span>${esc(r.title)}</span></div>
      <div class="vm">${meta}${rec && !r.done ? `<button type="button" class="btn sm" id="vw-pause">${isPaused(r) ? "恢复提醒" : "暂停提醒"}</button>` : ""}</div>
      ${parts.text.trim() ? `<div class="vs">${I("text")}${T.v.detail}</div><div class="vnote">${inline(parts.text.trim())}</div>` : ""}
      ${subs}${picsHtml}
      ${note && !pics.length ? `<button type="button" class="field linkn" data-open-note="${note.id}">${I("notebook-pen", "s16")}<span>${T.v.oldNote}：${esc(note.title || T.blankNote)}</span></button>` : ""}
    </div>
    <div class="df"><button type="button" class="btn ghost danger icon" id="vw-del" title="${T.del}" aria-label="${T.del}">${I("trash-2")}</button>${r.note_uid ? "" : `<button type="button" class="btn ghost" id="vw-tonote" title="${T.d.toNoteTip}">${I("notebook-pen")}${T.d.toNote}</button>`}<span class="sp"></span>${
      r.done || isPaused(r) ? "" : `${isRunning(r) ? "" : `<button type="button" class="btn go" id="vw-start">${I("play")}${T.v.start}</button>`}<button type="button" class="btn pri" id="vw-done">${I("check")}${T.v.done}</button>`
    }</div>`, r.id)) return;
  drawer.onclick = async (e) => {
    const el = e.target as HTMLElement;
    if (el.closest("[data-dclose]")) return hideDrawer();
    const img = el.closest<HTMLElement>("img[data-att]");
    if (img) return lightboxFrom(img, say);
    const on = el.closest<HTMLElement>("[data-open-note]");
    if (on) {
      hideDrawer();
      return openNote(Number(on.dataset.openNote));
    }
    if (el.closest("#vw-pause")) return void togglePause(r, el);
    if (el.closest("#vw-edit")) return openEditor(structuredClone(r));
    const sb = el.closest<HTMLElement>("[data-vsub]");
    if (sb) {
      const subs = parts.subs.map((s, i) => (i === Number(sb.dataset.vsub) ? { ...s, done: !s.done } : s));
      const saved = await api.saveReminder({ ...r, detail: joinSubs(parts.text, subs) }).catch((err) => void say(errText(err)));
      if (saved && sb.isConnected) openViewer(saved);
      return;
    }
    if (el.closest("#vw-chk, #vw-done")) {
      hideDrawer();
      return r.done ? void api.reminderAction(r.id, "undo").catch((err) => say(errText(err))) : completeMany([r.id]);
    }
    if (el.closest("#vw-start")) {
      hideDrawer();
      return startTodo(r);
    }
    if (el.closest("#vw-tonote")) {
      hideDrawer();
      return reminderToNote(r, r.title, r.detail);
    }
    if (el.closest("#vw-del")) {
      hideDrawer();
      return deleteReminder(r.id);
    }
  };
  drawer.onsubmit = (e) => e.preventDefault();
  drawerClose = hideDrawer;
}

/** 开始做：同时只算一条，已经有一条在做的先问一句（和提醒卡片上一样，需求-1.x 第 45.2 节） */
async function startTodo(r: Reminder) {
  const go = async () => {
    const saved = await api.reminderAction(r.id, "start").catch((err) => void say(errText(err)));
    if (saved) say(T.v.started(r.title));
  };
  const other = S.reminders.find((x) => isRunning(x) && x.id !== r.id);
  if (!other) return go();
  confirmBox(T.v.start, T.v.swapAsk(other.title, durText(runMs(other) / 1000)), T.v.swapGo, async () => {
    await api.reminderAction(other.id, "drop").catch((err) => say(errText(err)));
    await go();
  });
}

async function togglePause(r: Reminder, source?: HTMLElement) {
  try {
    const saved = await api.reminderAction(r.id, isPaused(r) ? "resume" : "pause");
    if (source?.isConnected) openViewer(saved);
    say(isPaused(saved) ? "已暂停，恢复时不会补响" : "已恢复，下次提醒在 " + fullWhen(saved.due_at));
  } catch (e) {
    say(errText(e));
  }
}

/** 完成几条（右键、多选、详情里）。暂停的条目不参与。 */
async function completeMany(ids: number[]) {
  const list = ids.map((id) => S.reminders.find((x) => x.id === id)).filter((r): r is Reminder => !!r && !r.done && !isPaused(r));
  const done: Reminder[] = [];
  for (const r of list) {
    const saved = await api.reminderAction(r.id, "done").catch((err) => void say(errText(err)));
    if (saved) done.push(saved);
  }
  if (!done.length) return;
  if (done.length > 1) return say(T.m.doneMany(done.length), () => Promise.all(done.filter((x) => !isRecurring(x.repeat)).map((x) => api.reminderAction(x.id, "undo"))));
  const one = done[0];
  if (isRecurring(one.repeat)) say(T.doneCycle(fullWhen(one.due_at)));
  else say(T.done(mascotOn()), () => api.reminderAction(one.id, "undo"));
}

// ---------- 一行提醒上的动作：完成、推迟、删除（删除能撤销） ----------

/** 提醒转成笔记（需求-1.x 第 42.2 节）：标题、备注（子项照样是 `- [ ]`）变成一篇笔记，提醒进回收站。
 *  提醒分类和笔记分类不是一套：有同名的就用，没有就不分类 */
async function reminderToNote(r: Reminder, title: string, body: string, dropPics: string[] = [], additions: { token: string; mime: string; name: string }[] = [], onConverted?: () => void) {
  const name = r.tag ? tagList().find((t) => t.id === r.tag)?.name : "";
  const cat = name ? noteCatList().find((c) => c.name === name)?.id ?? null : null;
  try {
    // 图片跟着进笔记（需求-1.x 第 47.1 节，后台做）；撤销把它们搬回来
    const n = await api.reminderToNote(r, title, body, cat, dropPics, additions);
    onConverted?.();
    say(T.toNoteDone, () => api.undoConvert(true, r.id, n.id));
    // 转换命令可能先于 data-changed 的列表读取返回。
    if (!S.notes.some(x => x.id === n.id)) S.notes.unshift(n);
    openNote(n.id);
  } catch (err) {
    say(errText(err));
  }
}

async function deleteReminder(id: number) {
  try {
    await api.deleteReminder(id);
    say(T.deletedToTrash, () => api.trashAction("reminder", id, "restore"));
  } catch (err) {
    say(errText(err));
  }
}

async function doneClick(chk: HTMLElement) {
  const id = Number(chk.dataset.chk);
  const r = S.reminders.find((x) => x.id === id);
  if (!r) return;
  if (chk.dataset.done === "1") {
    if (isRecurring(r.repeat)) return say(T.cycleUndo);
    await api.reminderAction(id, "undo").catch((err) => say(errText(err)));
    return;
  }
  chk.classList.add("on");
  const saved = await api.reminderAction(id, "done").catch((err) => void say(errText(err)));
  if (!saved) return chk.classList.remove("on");
  if (isRecurring(saved.repeat)) say(T.doneCycle(fullWhen(saved.due_at)));
  else say(T.done(mascotOn()), () => api.reminderAction(id, "undo"));
}

// 小菜单（推迟、笔记的 ⋯）：贴着按钮弹出，点外面关掉
const menu = $("#menu");
function closeMenu() {
  menu.hidden = true;
  menu.innerHTML = "";
  menu.onclick = null;
}

function placeMenu(btn: HTMLElement) {
  menu.hidden = false;
  const b = btn.getBoundingClientRect();
  const w = menu.offsetWidth;
  menu.style.left = `${Math.max(8, Math.min(b.right - w, innerWidth - w - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(b.bottom + 4, innerHeight - menu.offsetHeight - 8))}px`;
}

/** 推迟：N 分钟后、明天再说、推迟到…（打一句话） */
function snoozeMenu(btn: HTMLElement, id: number) {
  const min = S.settings?.snooze_min ?? 10;
  menu.innerHTML = `<button class="mi" data-snz="snooze">${I("alarm-clock")}${T.later(min)}</button>
    <button class="mi" data-snz="tomorrow">${I("sunrise")}${T.tomorrowSay}</button>
    <button class="mi" data-snz="to">${I("calendar-days")}${T.snoozeTo}</button>`;
  placeMenu(btn);
  menu.onclick = async (e) => {
    const m = (e.target as HTMLElement).closest<HTMLElement>("[data-snz]");
    if (!m) return;
    if (m.dataset.snz === "to") return snoozeTo(btn, id);
    closeMenu();
    const saved = await api.reminderAction(id, m.dataset.snz as "snooze" | "tomorrow").catch((err) => void say(errText(err)));
    if (saved) say(T.snoozedTo(timeCol(fireAt(saved), true)));
  };
}

/** 推迟到…：打一句话，实时写出理解成几点（和提醒卡片的「推迟到…」一样） */
function snoozeTo(btn: HTMLElement, id: number) {
  menu.innerHTML = `<div class="snz"><label class="field"><input id="snz-in" placeholder="${T.snoozePh}" autocomplete="off" spellcheck="false" aria-label="${T.snoozeTo}"></label>
    <span class="fhelp" id="snz-pv"></span><button class="btn sm pri" id="snz-go" disabled>${T.snoozeGo}</button></div>`;
  placeMenu(btn);
  const inp = $<HTMLInputElement>("#snz-in");
  const go = $<HTMLButtonElement>("#snz-go");
  let at: Date | null = null;
  inp.oninput = () => {
    const it = parseLocal(inp.value, new Date(), S.devices).find(hasTime);
    const d = it ? parseDT(it.due) : null;
    at = d && d > new Date() ? d : null;
    $("#snz-pv").textContent = !inp.value.trim() ? "" : at ? `→ ${fullWhen(fmtDT(at))}` : d ? T.snoozePast : T.d.notUnderstood;
    go.disabled = !at;
    go.textContent = at ? T.snoozeGoAt(timeCol(fmtDT(at), true)) : T.snoozeGo;
  };
  const apply = async () => {
    if (!at) return;
    const until = fmtDT(at);
    closeMenu();
    const saved = await api.reminderAction(id, "snooze_to", until).catch((err) => void say(errText(err)));
    if (saved) say(T.snoozedTo(timeCol(until, true)));
  };
  go.onclick = apply;
  inp.onkeydown = (e) => {
    if (e.key === "Enter" && !e.isComposing) void apply();
  };
  inp.focus();
}

document.addEventListener("mousedown", (e) => {
  if (!menu.hidden && !menu.contains(e.target as Node)) closeMenu();
});

// ---------- 右键菜单、多选（需求-1.x 第 47.2 节） ----------


/** 菜单弹在鼠标那里 */
function placeAt(x: number, y: number) {
  menu.hidden = false;
  const w = menu.offsetWidth;
  const h = menu.offsetHeight;
  menu.style.left = `${Math.max(8, Math.min(x, innerWidth - w - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, innerHeight - h - 8))}px`;
}
const mi = (act: string, ic: IconName, label: string, o: { del?: boolean; off?: boolean; tip?: string } = {}) =>
  `<button class="mi${o.del ? " danger" : ""}" data-m="${act}"${o.off ? " disabled" : ""}>${I(ic)}${esc(label)}${o.tip ? `<span class="mut">${esc(o.tip)}</span>` : ""}</button>`;
const MSEP = `<div class="msep"></div>`;

/** Ctrl 点一条条选，Shift 点从上次点的那条选到这条（照列表里现在的顺序） */
function pickRange(set: Set<number>, id: number, anchor: number, order: number[], shift: boolean) {
  const a = order.indexOf(anchor);
  const b = order.indexOf(id);
  if (shift && a >= 0 && b >= 0) order.slice(Math.min(a, b), Math.max(a, b) + 1).forEach((x) => set.add(x));
  else if (set.has(id)) set.delete(id);
  else set.add(id);
}

/** 选中的标出来；顶上换成一条工具栏 */
function paintPicks() {
  $$<HTMLElement>("#rem-groups [data-rid], #today-list [data-rid]").forEach((x) => x.classList.toggle("pick", pickR.has(Number(x.dataset.rid))));
  $$<HTMLElement>("#nb-items [data-nid]").forEach((x) => x.classList.toggle("pick", pickN.has(Number(x.dataset.nid))));
  const rs = $("#rem-sel");
  rs.hidden = !pickR.size;
  rs.closest(".pg")!.classList.toggle("picking", !!pickR.size);
  if (pickR.size) {
    const allDone = [...pickR].every((id) => S.reminders.find((x) => x.id === id)?.done);
    rs.innerHTML = `<b>${T.m.selN(pickR.size)}</b><span class="sub">${T.m.selTip}</span><span class="sp"></span>${allDone ? "" : `<button class="btn" data-bulk="done">${I("check")}${T.m.done}</button>`}<button class="btn" data-bulk="cat">${I("tag")}${T.m.cat}${I("chevron-down")}</button><button class="btn danger" data-bulk="del">${I("trash-2")}${T.m.del}</button><button class="btn ghost" data-bulk="clear">${T.m.cancel}</button>`;
  }
  const ns = $("#nb-sel");
  ns.hidden = !pickN.size;
  ns.closest(".pg")!.classList.toggle("picking", !!pickN.size);
  if (pickN.size) ns.innerHTML = `<b>${T.m.selNotes(pickN.size)}</b><span class="sub">${T.m.selTipNotes}</span><span class="sp"></span><button class="btn" data-bulk="move">${I("folder-input")}${T.m.move}${I("chevron-down")}</button><button class="btn danger" data-bulk="ndel">${I("trash-2")}${T.m.del}</button><button class="btn ghost" data-bulk="nclear">${T.m.cancel}</button>`;
}
function clearPicks() {
  if (!pickR.size && !pickN.size) return false;
  pickR.clear();
  pickN.clear();
  paintPicks();
  return true;
}

/** 列表里待办的顺序（Shift 点选一段用） */
const remOrder = () => $$<HTMLElement>("#rem-groups [data-rid], #today-list [data-rid]").map((x) => Number(x.dataset.rid));
const noteOrder = () => $$<HTMLElement>("#nb-items [data-nid]").map((x) => Number(x.dataset.nid));

/** 换分类的那一列（右键、工具栏共用） */
const catItems = (prefix: string) => tagList().map((t) => `<button class="mi" data-m="${prefix}:${esc(t.id)}"><span class="sq" style="${tagColor(t.color)}"></span>${esc(t.name)}</button>`).join("") + MSEP + mi(`${prefix}:`, "circle-off", T.m.noCatPick);
const folderItems = (prefix: string) =>
  noteCatList().map((c) => `<button class="mi" data-m="${prefix}:${esc(c.id)}" style="--d:${noteCatDepth(c.id)}"><span class="sq" style="${tagColor(c.color)}"></span>${esc(c.name)}</button>`).join("") + MSEP + mi(`${prefix}:`, "inbox", T.nfNone);

async function setCats(ids: number[], tag: string | null) {
  for (const id of ids) {
    const r = S.reminders.find((x) => x.id === id);
    if (r && (r.tag ?? null) !== tag) await api.saveReminder({ ...r, tag: tag as Tag | null }).catch((err) => say(errText(err)));
  }
  const name = tag ? (tagList().find((t) => t.id === tag)?.name ?? "") : T.m.noCatPick;
  say(ids.length > 1 ? T.m.catMany(ids.length, name) : T.m.catMany(1, name));
}

async function deleteMany(ids: number[]) {
  if (ids.length === 1) return deleteReminder(ids[0]);
  for (const id of ids) await api.deleteReminder(id).catch((err) => say(errText(err)));
  say(T.m.delMany(ids.length), () => Promise.all(ids.map((id) => api.trashAction("reminder", id, "restore"))));
}

async function moveNotes(ids: number[], to: string | null) {
  for (const id of ids) await api.setNoteTag(id, to).catch((err) => say(errText(err)));
  const where = to ? noteCatPath(to) : T.nfNone;
  if (ids.length === 1) say(T.nfMoved(S.notes.find((n) => n.id === ids[0])?.title || T.blankNote, where));
  else say(T.m.movedMany(ids.length, where));
}

async function deleteNotes(ids: number[]) {
  if (ids.some((id) => id === edNote?.id)) dropEdit();
  for (const id of ids) await api.deleteNote(id).catch((err) => say(errText(err)));
  say(ids.length > 1 ? T.m.delNotesMany(ids.length) : T.deletedToTrash, () => Promise.all(ids.map((id) => api.trashAction("note", id, "restore"))));
}

/** 菜单里点了哪一项：待办、笔记的右键和工具栏的下拉都走这里 */
async function menuPick(act: string, ids: number[]) {
  closeMenu();
  const r = ids.length === 1 ? S.reminders.find((x) => x.id === ids[0]) : undefined;
  const n = ids.length === 1 ? S.notes.find((x) => x.id === ids[0]) : undefined;
  const [k, arg = ""] = act.split(/:(.*)/s);
  if (k === "done") return r?.done ? void api.reminderAction(r.id, "undo").catch((err) => say(errText(err))) : completeMany(ids);
  if (k === "start" && r) return startTodo(r);
  if (k === "edit" && r) return openEditor(structuredClone(r));
  if (k === "tonote" && r) return reminderToNote(r, r.title, r.detail);
  if (k === "del") return deleteMany(ids);
  if (k === "cat") return setCats(ids, arg || null);
  if (k === "pin" && n) {
    await api.pinNote(n.id, !n.pinned_at).catch((err) => say(errText(err)));
    return say(n.pinned_at ? T.unpinned : T.pinnedNow);
  }
  if (k === "totodo" && n) return noteToTodo(n);
  if (k === "win" && n) return openNoteWindow(n.id);
  if (k === "move") return moveNotes(ids, arg || null);
  if (k === "ndel") return deleteNotes(ids);
}

/** 右键一条待办；在选中的几条上右键是这几条一起 */
function remMenu(e: MouseEvent, r: Reminder) {
  const many = pickR.size > 1 && pickR.has(r.id);
  if (!many) clearPicks();
  const ids = many ? [...pickR] : [r.id];
  if (many) {
    const allDone = ids.every((id) => S.reminders.find((x) => x.id === id)?.done);
    menu.innerHTML = (allDone ? "" : mi("done", "check", T.m.doneN(ids.length))) + mi("catmenu", "tag", T.m.cat) + MSEP + mi("del", "trash-2", T.m.delN(ids.length), { del: true });
  } else {
    const undated = isUndated(r);
    menu.innerHTML =
      mi("done", "check", r.done ? T.m.undo : T.m.done, { off: isPaused(r) }) +
      mi("start", "play", T.m.start, { off: r.done || isPaused(r) || isRunning(r) }) +
      mi("snooze", "alarm-clock", T.m.snooze, { off: undated || r.done || isPaused(r), tip: undated ? T.m.noDate : "" }) +
      mi("edit", "pencil", T.m.edit) +
      MSEP +
      mi("catmenu", "tag", T.m.cat) +
      (r.note_uid ? "" : mi("tonote", "notebook-pen", T.m.toNote)) +
      MSEP +
      mi("del", "trash-2", T.m.del, { del: true });
  }
  placeAt(e.clientX, e.clientY);
  menu.onclick = (ev) => {
    const m = (ev.target as HTMLElement).closest<HTMLElement>("[data-m]");
    if (!m || (m as HTMLButtonElement).disabled) return;
    const act = m.dataset.m!;
    // 换分类、推迟：菜单里换成下一层，还在原来的位置
    if (act === "catmenu") {
      menu.innerHTML = catItems("cat");
      return placeAt(e.clientX, e.clientY);
    }
    if (act === "snooze") {
      const at = document.createElement("span");
      at.style.cssText = `position:fixed;left:${e.clientX}px;top:${e.clientY}px`;
      document.body.appendChild(at);
      snoozeMenu(at, r.id);
      return at.remove();
    }
    void menuPick(act, ids).then(() => {
      if (many) clearPicks();
    });
  };
}

/** 右键一篇笔记；在选中的几篇上右键是这几篇一起（只能移到文件夹、删除） */
function noteCtxMenu(e: MouseEvent, n: Note) {
  const many = pickN.size > 1 && pickN.has(n.id);
  if (!many) clearPicks();
  const ids = many ? [...pickN] : [n.id];
  menu.innerHTML = many
    ? mi("movemenu", "folder-input", T.m.move) + MSEP + mi("ndel", "trash-2", T.m.delNotesN(ids.length), { del: true })
    : mi("pin", n.pinned_at ? "pin-off" : "pin", n.pinned_at ? T.m.unpin : T.m.pin) +
      mi("totodo", "list-todo", T.m.toTodo) +
      mi("movemenu", "folder-input", T.m.move) +
      mi("win", "app-window", T.m.window) +
      MSEP +
      mi("ndel", "trash-2", T.m.del, { del: true });
  placeAt(e.clientX, e.clientY);
  menu.onclick = (ev) => {
    const m = (ev.target as HTMLElement).closest<HTMLElement>("[data-m]");
    if (!m) return;
    if (m.dataset.m === "movemenu") {
      menu.innerHTML = folderItems("move");
      return placeAt(e.clientX, e.clientY);
    }
    void menuPick(m.dataset.m!, ids).then(() => {
      if (many) clearPicks();
    });
  };
}

document.addEventListener("contextmenu", (e) => {
  const el = e.target as HTMLElement;
  if (el.closest("input, textarea, .cm-editor, #drawer")) return;
  const row = el.closest<HTMLElement>("#rem-groups [data-rid], #today-list [data-rid]");
  const r = row ? S.reminders.find((x) => x.id === Number(row.dataset.rid)) : undefined;
  if (r) {
    e.preventDefault();
    return remMenu(e, r);
  }
  const nb = el.closest<HTMLElement>("#nb-items [data-nid]");
  const n = nb ? S.notes.find((x) => x.id === Number(nb.dataset.nid)) : undefined;
  if (n) {
    e.preventDefault();
    noteCtxMenu(e, n);
  }
});

// 顶上的工具栏
$("#rem-sel").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-bulk]");
  if (!b) return;
  const ids = [...pickR];
  const k = b.dataset.bulk;
  if (k === "clear") return void clearPicks();
  if (k === "cat") {
    menu.innerHTML = catItems("cat");
    placeMenu(b);
    menu.onclick = (ev) => {
      const m = (ev.target as HTMLElement).closest<HTMLElement>("[data-m]");
      if (m) void menuPick(m.dataset.m!, ids).then(clearPicks);
    };
    return;
  }
  void menuPick(k === "done" ? "done" : "del", ids).then(clearPicks);
});
$("#nb-sel").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-bulk]");
  if (!b) return;
  const ids = [...pickN];
  if (b.dataset.bulk === "nclear") return void clearPicks();
  if (b.dataset.bulk === "move") {
    menu.innerHTML = folderItems("move");
    placeMenu(b);
    menu.onclick = (ev) => {
      const m = (ev.target as HTMLElement).closest<HTMLElement>("[data-m]");
      if (m) void menuPick(m.dataset.m!, ids).then(clearPicks);
    };
    return;
  }
  void menuPick("ndel", ids).then(clearPicks);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !modalOpen() && drawer.hidden && menu.hidden && clearPicks()) e.preventDefault();
});

/** 笔记转成待办（需求-1.x 第 47.1 节）：搬过去，标题、正文（补充说明）、图片跟着走，笔记进回收站，能撤销 */
let convertingNote = false;
async function noteToTodo(n: Note) {
  if (convertingNote) return;
  convertingNote = true;
  const doc = n.id === edNote?.id ? $("#nb-doc") : null;
  if (doc) doc.inert = true;
  try {
    if (doc && !(await flushActive())) return;
    if (!(await writes.waitForNote(n.id))) return say("这篇笔记还没保存好，请先处理保存提示");
    const detached = (await api.noteWindows()).includes(n.id);
    const cur = await api.getNote(n.id);
    if (!cur || cur.uid !== n.uid) throw new Error(TN.noteGone);
    const convert = (current: Note) => {
      const name = current.tag ? noteCatDef(current.tag)?.name : "";
      const tag = name ? (tagList().find((t) => t.name === name)?.id ?? null) : null;
      return api.noteToReminder(current, tag, detached);
    };
    const shown = doc ? edNote : n;
    if (!detached && (cur.body !== shown?.body || cur.title !== shown.title || cur.tag !== shown.tag || cur.reminder_id !== shown.reminder_id))
      throw new Error("笔记已在别处修改，请核对后再转换");
    const r = detached ? await withDetachedNote(cur, convert) : await convert(cur);
    if (edNote?.id === cur.id) dropEdit();
    say(T.m.toTodoDone(r.title || T.blankNote), () => api.undoConvert(false, r.id, cur.id));
  } catch (err) {
    say(errText(err));
  } finally {
    if (doc) doc.inert = false;
    convertingNote = false;
  }
}

// 内容区里的点击：完成勾、一行上的按钮、点一行改提醒；图片、文件、链接、笔记里的表格
$("#main").addEventListener("click", async (e) => {
  const el = e.target as HTMLElement;
  // 编辑器里的图片、文件、链接、表格由编辑器自己管
  if (el.closest("#drawer, #pal, .cm-editor")) return;
  const att = el.closest<HTMLElement>("[data-att]");
  // 图片用自己的看大图（← → 切同一条里的别的图片）；不是图片的附件用系统的程序打开
  if (att?.tagName === "IMG") return lightboxFrom(att, say);
  if (att) return void api.openAttachment(att.dataset.att!).then((shown) => shown && say(TN.fileRevealed), (err) => say(errText(err)));
  // 文件卡片旁边的「另存为…」：用原来的名字存一份
  const sv = el.closest<HTMLElement>("[data-saveas]");
  if (sv) {
    const p = await api.saveAttachmentAs(sv.dataset.saveas!).catch((err) => void say(errText(err)));
    if (p) say(TN.lbSaved(p));
    return;
  }
  const fc = el.closest<HTMLElement>("[data-file]");
  if (fc) return void openFile(fc);
  // 笔记里格子、卡片、链接旁边的复制按钮
  const cp = el.closest<HTMLElement>("[data-copy]");
  if (cp) {
    await copyText(cp.dataset.copy!);
    const t = cp.dataset.copy!.replace(/\s+/g, " ");
    return say(T.copied(t.length > 30 ? t.slice(0, 30) + "…" : t));
  }
  // 笔记里表格右上角的「格子编辑」
  const tg = el.closest<HTMLElement>("#nb-doc [data-tgrid]");
  if (tg) return gridFromDoc(Number(tg.dataset.tgrid));
  // 笔记里的表格：切换样子、搜索、分组、展开、改一行
  if (el.closest("#nb-doc .tblock") || document.querySelector("#nb-doc [data-tmenu][aria-expanded=true]")) {
    const ctx = noteTableCtx();
    if (ctx && (await tableClick(el, ctx))) return;
  }
  const link = el.closest<HTMLElement>("[data-href]");
  if (link) return void api.openUrl(link.dataset.href!).catch((err) => say(errText(err)));
  const chk = el.closest<HTMLElement>("[data-chk]");
  if (chk) return void doneClick(chk);
  const ract = el.closest<HTMLElement>("[data-ract]");
  const row = el.closest<HTMLElement>("[data-rid]");
  const r = row ? S.reminders.find((x) => x.id === Number(row.dataset.rid)) : null;
  if (ract && r) {
    if (ract.dataset.ract === "toggle-pause") return void togglePause(r);
    if (ract.dataset.ract === "snooze") return snoozeMenu(ract, r.id);
    if (ract.dataset.ract === "del") return void deleteReminder(r.id);
    if (ract.dataset.ract === "drop") return void api.reminderAction(r.id, "drop").then(() => say(T.dropped(r.title)), (err) => say(errText(err)));
    if (ract.dataset.ract === "edit") return openEditor(structuredClone(r));
  }
  // Ctrl / Shift 点：多选（需求-1.x 第 47.2 节）
  if (r && (e.ctrlKey || e.metaKey || e.shiftKey)) {
    pickR.size || pickN.clear();
    pickRange(pickR, r.id, anchorR, remOrder(), e.shiftKey);
    anchorR = r.id;
    return paintPicks();
  }
  if (r) {
    clearPicks();
    anchorR = r.id;
    // 双击直接改；单击先看详情
    return e.detail >= 2 ? openEditor(structuredClone(r)) : openViewer(r);
  }
  const on = el.closest<HTMLElement>("[data-open-note]");
  if (on) return openNote(Number(on.dataset.openNote));
  if (el.closest("[data-newnote]")) newNoteHere();
  if (el.closest("[data-goundated]")) showUndated();
});

// ---------- 提醒页 ----------

/** 「没定时间」那一组收起着（这台电脑记着） */
const UNDATED_SHUT = "undated_shut";

/** 列表里认得的待办：新冒出来的（刚记的）闪一下、滚到看得见（需求-1.x 第 47.2 节）。第一次画时都算认得 */
let knownR: Set<number> | null = null;
let freshR: number[] = [];
function takeFresh() {
  const ids = S.reminders.filter((r) => !r.done).map((r) => r.id);
  freshR = knownR ? ids.filter((id) => !knownR!.has(id)) : [];
  knownR = new Set(ids);
  // 新记了没定时间的：那一组收起着就打开
  if (freshR.some((id) => isUndated(S.reminders.find((r) => r.id === id)!))) localStorage.removeItem(UNDATED_SHUT);
}
function flashNew() {
  const rows = freshR.flatMap((id) => $$<HTMLElement>(`#rem-groups [data-rid="${id}"], #today-list [data-rid="${id}"]`));
  rows.forEach((x) => {
    x.classList.remove("flash");
    void x.offsetWidth;
    x.classList.add("flash");
  });
  // 正看着的那一页里滚到第一条新的
  rows.find((x) => x.offsetParent)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function renderReminders() {
  takeFresh();
  // 正看着的分类被删掉了：回到全部
  if (S.rTag && !tagList().some((t) => t.id === S.rTag)) S.rTag = null;
  const inTag = (list: Reminder[]) => (S.rTag ? list.filter((r) => matchTag(r, S.rTag!)) : list);
  const todo = inTag(S.reminders.filter((r) => !r.done && !isPaused(r)));
  $$("#rmode [data-rmode]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.rmode === S.rMode)));
  $("#new-rem [data-t]").textContent = S.rMode === "cycle" ? T.ui.newCycle : T.ui.newRem;
  const t = S.rTag ? tagList().find((x) => x.id === S.rTag) : null;
  $("#batch-open").hidden = S.rMode !== "cycle" || !t || !canBatch(t.id);
  $("#rem-tag").innerHTML = t ? `<button class="tag" style="${tagColor(t.color)}" title="${T.allCats}">${esc(t.name)}${I("x")}</button>` : "";
  $("#rem-sub").textContent = todo.length ? T.remLeft(todo.length) : "";

  const now = new Date();
  let html = "";
  if (S.rMode === "done") {
    const list = inTag(S.reminders.filter((r) => r.done))
      .sort((a, b) => (b.completed_at ?? "").localeCompare(a.completed_at ?? ""))
      .slice(0, 200);
    const tk = todayKey();
    const yk = dayStr(addDays(now, -1));
    const parts: [string, (d: string) => boolean][] = [[T.today, (d) => d === tk], [T.yesterday, (d) => d === yk], [T.earlier, (d) => d < yk]];
    for (const [title, test] of parts) {
      const rows = list.filter((r) => test((r.completed_at ?? "").slice(0, 10)));
      if (rows.length) html += grp(title, rows.map((r) => remRow(r, { done: true })).join(""), { n: rows.length });
    }
    if (!html) html = emptyHtml("normal", T.noDone, T.noDoneSub, "rem-done");
  } else if (S.rMode === "cycle") {
    const list = inTag(S.reminders.filter((r) => !r.done && isRecurring(r.repeat))).sort(byFire);
    const kinds: [string, RepeatKind[]][] = [
      [T.cyDaily, ["daily", "weekdays", "interval"]],
      [T.cyWeekly, ["weekly"]],
      [T.cyMonthly, ["monthly", "month_last", "month_nth"]],
      [T.cyYearly, ["yearly", "lunar_yearly"]],
    ];
    for (const [title, ks] of kinds) {
      const rows = list.filter((r) => ks.includes(r.repeat.kind));
      if (rows.length) html += grp(title, rows.map((r) => remRow(r, { loose: true })).join(""), { n: rows.length });
    }
    if (!html) html = emptyHtml("normal", T.noCycle, T.noCycleSub, "rem-cycle");
  } else {
    // 按时间分组：过点了、今天、明天、这周、以后（周期的按下一次）
    const day = (n: number) => dayStr(addDays(now, n));
    const buckets: [string, (r: Reminder) => boolean, boolean][] = [
      [T.late, (r) => isLate(r, now), true],
      [T.today, (r) => fireAt(r).slice(0, 10) === day(0), false],
      [T.tomorrow, (r) => fireAt(r).slice(0, 10) === day(1), false],
      [T.thisWeek, (r) => fireAt(r).slice(0, 10) > day(1) && fireAt(r).slice(0, 10) < day(7), false],
      [T.later2, (r) => fireAt(r).slice(0, 10) >= day(7), false],
    ];
    const running = todo.filter((r) => isRunning(r));
    if (running.length) html += grp(T.runningH, running.map((r) => remRow(r)).join(""));
    let rest = todo.filter((r) => !isUndated(r) && !isRunning(r)).sort(byFire);
    for (const [title, test, late] of buckets) {
      const rows = rest.filter(test);
      rest = rest.filter((r) => !test(r));
      if (rows.length) html += grp(title, rows.map((r) => remRow(r)).join(""), { n: rows.length, late });
    }
    // 没定时间的放在最下面一组（先记的在前），和今天页一样；以前单独一栏，刚记的找不着（需求-1.x 第 47.2 节）。组名点了能收起，这台电脑记着
    const undated = todo.filter((r) => isUndated(r) && !isRunning(r)).sort((a, b) => a.created_at.localeCompare(b.created_at));
    if (undated.length) {
      const shut = localStorage.getItem(UNDATED_SHUT) === "1";
      html += `<div class="grp${shut ? " shut" : ""}" id="grp-undated"><h5><button class="lnk fold" data-fold aria-expanded="${!shut}">${I(shut ? "chevron-right" : "chevron-down")}${esc(T.ui.rmUndated)} · ${undated.length}</button></h5>${shut ? "" : undated.map((r) => remRow(r)).join("")}</div>`;
    }
    if (!html) html = S.rTag ? emptyHtml("normal", T.noRemInTag, "", "rem-tag") : emptyHtml("sleep", T.noRem(mascotOn()), T.noRemSub);
  }
  $("#rem-groups").innerHTML = html;
  flashNew();
  $$<HTMLElement>("#rem-groups [data-rid]").forEach((x) => x.classList.toggle("pick", pickR.has(Number(x.dataset.rid))));
}

// 「没定时间」组名：点了收起 / 展开
$("#rem-groups").addEventListener("click", (e) => {
  if (!(e.target as HTMLElement).closest("[data-fold]")) return;
  e.stopPropagation();
  if (localStorage.getItem(UNDATED_SHUT) === "1") localStorage.removeItem(UNDATED_SHUT);
  else localStorage.setItem(UNDATED_SHUT, "1");
  renderReminders();
});

$("#batch-open").onclick = () => {
  const tag = tagList().find(t => t.id === S.rTag);
  if (S.rMode === "cycle" && tag && canBatch(tag.id)) openBatch(tag, say);
};
$("#rmode").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-rmode]");
  if (!b) return;
  S.rMode = b.dataset.rmode as typeof S.rMode;
  renderReminders();
});
$("#rem-tag").addEventListener("click", () => {
  S.rTag = null;
  renderReminders();
  renderCounts();
});

// 侧栏：几个页面、提醒分类（只看这一类，再点一下回到全部）、管理分类
$(".sbar").addEventListener("click", (e) => {
  const el = e.target as HTMLElement;
  if (el.closest("#tags-edit")) return openSettings("remind", "tags");
  const tag = el.closest<HTMLElement>("[data-tagnav]");
  if (tag) {
    S.rTag = S.view === "reminders" && S.rTag === tag.dataset.tagnav ? null : tag.dataset.tagnav!;
    if (S.rMode === "done") S.rMode = "todo";
    return go("reminders");
  }
  const nav = el.closest<HTMLElement>(".nv[data-view]");
  if (!nav) return;
  if (nav.dataset.view === "reminders") S.rTag = null;
  go(nav.dataset.view as View);
});

// ---------- 笔记本：左边列表，右边正文 ----------

function filteredNotes() {
  const q = S.q.trim().toLowerCase();
  const inCat = notesInFolder(S.notes, S.nCat);
  return q ? inCat.filter((n) => n.title.toLowerCase().includes(q) || n.body.toLowerCase().includes(q)) : inCat;
}

/** 笔记本列表上面那一排：全部、各个笔记分类、没分类的（有的话）。点一下筛，再点一下回到全部 */
function renderNoteCats() {
  if (S.nCat !== "all" && S.nCat !== "none" && !noteCatDef(S.nCat)) S.nCat = "all";
  const none = S.notes.filter((x) => !noteCatDef(x.tag)).length;
  const items: [string, string, string][] = [
    ["all", T.all, ""],
    ...noteCatList().map((t) => [t.id, noteCatPath(t.id), tagColor(t.color)] as [string, string, string]),
    ...(none && none < S.notes.length ? [["none", T.noCat, ""] as [string, string, string]] : []),
  ];
  $("#nb-cats").innerHTML = items
    .map(
      ([id, name, color]) =>
        `<button class="nbc" data-ncat="${esc(id)}" ${color ? `style="${color}"` : ""} aria-pressed="${S.nCat === id}">${color ? '<i class="sq"></i>' : ""}${esc(name)}</button>`,
    )
    .join("");
}

$("#nb-cats").addEventListener("click", (e) => {
  const c = (e.target as HTMLElement).closest<HTMLElement>("[data-ncat]");
  if (!c) return;
  if (S.editing) finishEdit();
  S.nCat = c.dataset.ncat === S.nCat ? "all" : c.dataset.ncat!;
  renderNotes();
});

/** 升级时把「提醒附图」里的图片搬回了各自的待办上（需求-1.x 第 47.1 节）：待办页顶上说一声，点「知道了」就不再说 */
let picsTip = 0;
function renderPicsTip() {
  const tip = $("#rem-tip");
  tip.hidden = !picsTip;
  tip.innerHTML = picsTip ? `${I("info")}<div>${esc(T.picsBack(picsTip))}</div><button class="btn sm ghost" data-tip="ok">${T.gotIt}</button>` : "";
}
void api.todoPicsTip().then((n) => {
  picsTip = n;
  renderPicsTip();
}, () => {});
$("#rem-tip").addEventListener("click", (e) => {
  if (!(e.target as HTMLElement).closest("[data-tip]")) return;
  picsTip = 0;
  renderPicsTip();
  void api.todoPicsTipClear().catch(() => {});
});

// ---------- 笔记文件夹：在笔记本页，侧栏下面那组换成文件夹树（需求-1.x 第 45.3 节） ----------

// 收起了哪几个文件夹，只记在这台电脑的这个窗口里
const NF_CLOSED = "nf-closed";
let nfClosed = new Set<string>();
try {
  nfClosed = new Set(JSON.parse(localStorage.getItem(NF_CLOSED) ?? "[]"));
} catch {
  /* 读不到就都展开 */
}
/** 正在新建（在哪个文件夹下面，null 是最外层）或者改名的那个 */
let nfEdit: { mode: "new"; parent: string | null } | { mode: "ren"; id: string } | null = null;
/** 正在重画文件夹树：输入框被换掉时的 focusout 不算写完 */
let nfDrawing = false;

/** 文件夹里（连下面几层）有几篇 */
const nfCount = (id: string) => notesInFolder(S.notes, id).length;

function renderFolders() {
  const box = $("#side-folders");
  // 写到一半被重画（同步来了数据）：接着写
  const key = nfEdit ? (nfEdit.mode === "new" ? `new:${nfEdit.parent ?? ""}` : `ren:${nfEdit.id}`) : "";
  const prev = box.querySelector<HTMLInputElement>("#nf-in");
  const kept = prev && key && prev.dataset.k === key ? prev.value : null;
  const input = (v = "") =>
    `<input class="field nfin" id="nf-in" data-k="${esc(key)}" value="${esc(kept ?? v)}" maxlength="8" placeholder="${T.nfPh}" aria-label="${T.nfPh}">`;
  const newRow = (parent: string | null, d: number, color: string) =>
    nfEdit?.mode === "new" && nfEdit.parent === parent ? `<div class="sb-cat nfr" style="${tagColor(color)};--d:${d}"><span class="cv"></span><span class="sq"></span>${input()}</div>` : "";
  const row = (t: TagDef): string => {
    const d = noteCatDepth(t.id);
    const kids = noteCatKids(t.id);
    const open = !nfClosed.has(t.id);
    const ren = nfEdit?.mode === "ren" && nfEdit.id === t.id;
    return (
      `<div class="sb-cat nfr${S.nCat === t.id ? " on" : ""}" data-nf="${esc(t.id)}" data-nfdrop="${esc(t.id)}" draggable="${!ren}" role="treeitem" tabindex="0" ${kids.length ? `aria-expanded="${open}"` : ""} style="${tagColor(t.color)};--d:${d}" title="${esc(noteCatPath(t.id))}">
        <span class="cv" data-nftog="${esc(t.id)}">${kids.length ? I(open ? "chevron-down" : "chevron-right") : ""}</span><span class="sq"></span>${
          ren ? input(t.name) : `<span class="lb">${esc(t.name)}</span><span class="n num">${count(nfCount(t.id))}</span><button class="more" data-nfmenu="${esc(t.id)}" title="${T.nfMore}" aria-label="${T.nfMore}">${I("ellipsis")}</button>`
        }</div>` +
      (open ? kids.map(row).join("") : "") +
      newRow(t.id, d + 1, t.color)
    );
  };
  const top = (id: "all" | "none", ic: IconName, name: string, n: number) =>
    `<div class="sb-cat nfr top${S.nCat === id ? " on" : ""}" data-nf="${id}" data-nfdrop="${id}" role="treeitem" tabindex="0"><span class="cv">${I(ic)}</span><span class="lb">${name}</span><span class="n num">${count(n)}</span></div>`;
  const none = S.notes.filter((n) => !noteCatDef(n.tag)).length;
  nfDrawing = true;
  box.innerHTML =
    top("all", "layers", T.nfAll, S.notes.length) +
    noteCatKids(null).map(row).join("") +
    newRow(null, 0, "gray") +
    (none ? top("none", "inbox", T.nfNone, none) : "");
  nfDrawing = false;
  const inp = box.querySelector<HTMLInputElement>("#nf-in");
  if (inp) {
    inp.focus();
    if (kept === null) inp.select();
  }
}

/** 选一个文件夹：笔记本里只看它（连下面几层） */
function pickFolder(id: string) {
  if (S.editing) finishEdit();
  S.nCat = id;
  if (S.view !== "notes") return go("notes");
  renderNotes();
}

/** 笔记分类改了：存进设置（几台电脑共用），各处跟着刷新 */
async function saveNoteCats(list: TagDef[]) {
  if (!S.settings) return false;
  const previous = S.settings;
  try {
    await api.saveSettings({ ...previous, note_cats: list });
  } catch (err) {
    say(errText(err));
    renderFolders();
    return false;
  }
  // 保存过程中若已收到更新的 settings-changed，保留事件带来的最新值。
  if (S.settings === previous) {
    S.settings.note_cats = list;
    setNoteCats(list);
  }
  renderAll();
  return true;
}

/** 新建、改名写完了：同一层不能重名 */
async function nfCommit() {
  const e = nfEdit;
  const name = $<HTMLInputElement>("#nf-in")?.value.trim() ?? "";
  nfEdit = null;
  if (!e || !name) return renderFolders();
  const list = noteCatList();
  const parent = e.mode === "new" ? e.parent : (noteCatDef(e.id)?.parent ?? null);
  const same = (t: TagDef) => (parent ? t.parent === parent : !noteCatUp(t.id));
  if (list.some((t) => same(t) && t.name === name && (e.mode === "new" || t.id !== e.id))) {
    say(T.nfTaken(name));
    return renderFolders();
  }
  if (e.mode === "ren") return saveNoteCats(list.map((t) => (t.id === e.id ? { ...t, name } : t)));
  if (list.length >= MAX_NOTE_CATS) {
    say(T.nfFull(MAX_NOTE_CATS));
    return renderFolders();
  }
  // 子文件夹跟上一层同一个颜色；最外层的挑一个还没用过的
  const used = new Set(list.map((t) => t.color));
  const color = parent ? (noteCatDef(parent)?.color ?? "gray") : (TAG_COLORS.find((c) => !used.has(c)) ?? "gray");
  const id = "t" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  if (parent) nfClosed.delete(parent);
  await saveNoteCats([...list, { id, name, color, ...(parent ? { parent } : {}) }]);
}

function saveClosed() {
  try {
    localStorage.setItem(NF_CLOSED, JSON.stringify([...nfClosed]));
  } catch {
    /* 存不了就只管这一次 */
  }
}

/** 文件夹的「⋯」：新建子文件夹、改名、换颜色、删除 */
function folderMenu(btn: HTMLElement, id: string) {
  const t = noteCatDef(id);
  if (!t) return;
  const deep = noteCatDepth(id) >= MAX_NOTE_DEPTH - 1;
  const up = noteCatUp(id);
  menu.innerHTML = `<button class="mi" data-fm="new" ${deep ? "disabled" : ""}>${I("folder-plus")}${T.nfNewSub}${deep ? `<small class="mut">${T.nfMaxDepth}</small>` : ""}</button>
    <button class="mi" data-fm="ren">${I("pencil")}${T.nfRename}</button>
    <div class="nfsw" role="group" aria-label="${T.nfColor}">${TAG_COLORS.map((c) => `<button data-fmc="${c}" style="${tagColor(c)}" aria-pressed="${c === t.color}" aria-label="${c}"></button>`).join("")}</div>
    <button class="mi danger" data-fm="del">${I("trash-2")}${T.nfDel}</button>`;
  placeMenu(btn);
  menu.onclick = async (e) => {
    const el = e.target as HTMLElement;
    const c = el.closest<HTMLElement>("[data-fmc]");
    if (c) {
      closeMenu();
      return saveNoteCats(noteCatList().map((x) => (x.id === id ? { ...x, color: c.dataset.fmc! } : x)));
    }
    const b = el.closest<HTMLButtonElement>("[data-fm]");
    if (!b || b.disabled) return;
    if (b.dataset.fm === "del") {
      if (!armed(b, T.nfDelSure(up?.name ?? T.nfNone))) return;
      closeMenu();
      // 正看着它：删完看上一层（看着它下面的，那个文件夹还在，不动）
      const here = S.nCat === id;
      try {
        const n = await api.deleteNoteFolder(id);
        if (here) {
          S.nCat = up?.id ?? "all";
          renderNotes();
        }
        say(T.nfDeleted(t.name, n, up?.name ?? T.nfNone));
      } catch (err) {
        say(errText(err));
      }
      return;
    }
    closeMenu();
    if (b.dataset.fm === "new") {
      nfClosed.delete(id);
      nfEdit = { mode: "new", parent: id };
    } else nfEdit = { mode: "ren", id };
    renderFolders();
  };
}

$("#nf-new").addEventListener("click", () => {
  nfEdit = { mode: "new", parent: null };
  renderFolders();
});

$("#side-folders").addEventListener("click", (e) => {
  const el = e.target as HTMLElement;
  if (el.closest("#nf-in")) return;
  const m = el.closest<HTMLElement>("[data-nfmenu]");
  if (m) return folderMenu(m, m.dataset.nfmenu!);
  const tg = el.closest<HTMLElement>("[data-nftog]");
  if (tg && noteCatKids(tg.dataset.nftog!).length) {
    const id = tg.dataset.nftog!;
    if (!nfClosed.delete(id)) nfClosed.add(id);
    saveClosed();
    return renderFolders();
  }
  const f = el.closest<HTMLElement>("[data-nf]");
  if (f) pickFolder(f.dataset.nf!);
});

$("#side-folders").addEventListener("keydown", (e) => {
  const el = e.target as HTMLElement;
  if (e.isComposing) return;
  if (el.id === "nf-in") {
    if (e.key === "Enter") void nfCommit();
    else if (e.key === "Escape") {
      e.stopPropagation();
      nfEdit = null;
      renderFolders();
    }
    return;
  }
  const f = el.closest<HTMLElement>("[data-nf]");
  if (f && (e.key === "Enter" || e.key === " ")) {
    e.preventDefault();
    pickFolder(f.dataset.nf!);
  }
});

// 写名字时点到别处：照样存
$("#side-folders").addEventListener("focusout", (e) => {
  if ((e.target as HTMLElement).id === "nf-in" && nfEdit && !nfDrawing) void nfCommit();
});

// 拖动：笔记拖到文件夹上换地方，文件夹拖进别的文件夹（拖到「全部」上是挪到最外层）
let dragging: { note: number; many: number[] } | { folder: string } | null = null;
document.addEventListener("dragstart", (e) => {
  const el = e.target as HTMLElement;
  const n = el.closest?.<HTMLElement>("#nb-items [data-nid]");
  const f = el.closest?.<HTMLElement>("#side-folders [data-nf]");
  // 拖选中的那几篇里的一篇：几篇一起拖
  const nid = n ? Number(n.dataset.nid) : 0;
  dragging = n ? { note: nid, many: pickN.has(nid) && pickN.size > 1 ? [...pickN] : [nid] } : f && noteCatDef(f.dataset.nf) ? { folder: f.dataset.nf! } : null;
  if (!dragging || !e.dataTransfer) return;
  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData("text/plain", "");
});
document.addEventListener("dragend", () => {
  dragging = null;
  $$(".nfr.drop").forEach((x) => x.classList.remove("drop"));
});
$("#side-folders").addEventListener("dragover", (e) => {
  const d = (e.target as HTMLElement).closest<HTMLElement>("[data-nfdrop]");
  if (!d || !dragging) return;
  e.preventDefault();
  $$(".nfr.drop").forEach((x) => x !== d && x.classList.remove("drop"));
  d.classList.add("drop");
});
$("#side-folders").addEventListener("dragleave", (e) => {
  const d = (e.target as HTMLElement).closest<HTMLElement>("[data-nfdrop]");
  if (d && !d.contains(e.relatedTarget as Node)) d.classList.remove("drop");
});
$("#side-folders").addEventListener("drop", async (e) => {
  const d = (e.target as HTMLElement).closest<HTMLElement>("[data-nfdrop]");
  const what = dragging;
  dragging = null;
  $$(".nfr.drop").forEach((x) => x.classList.remove("drop"));
  if (!d || !what) return;
  e.preventDefault();
  const to = d.dataset.nfdrop === "all" || d.dataset.nfdrop === "none" ? null : d.dataset.nfdrop!;
  if ("note" in what && what.many.length > 1) {
    await moveNotes(what.many, to);
    return void clearPicks();
  }
  if ("note" in what) {
    const n = S.notes.find((x) => x.id === what.note);
    if (!n || (n.tag ?? null) === to) return;
    try {
      await api.setNoteTag(n.id, to);
      say(T.nfMoved(n.title || T.blankNote, to ? noteCatPath(to) : T.nfNone));
    } catch (err) {
      say(errText(err));
    }
    return;
  }
  const f = noteCatDef(what.folder);
  if (!f || (f.parent ?? null) === to || f.id === to) return;
  if (to && noteCatAll(f.id).includes(to)) return say(T.nfIntoSelf);
  // 拖过去以后最深的一层不能超过 3 层
  const height = (id: string): number => 1 + Math.max(0, ...noteCatKids(id).map((k) => height(k.id)));
  if (to && noteCatDepth(to) + 1 + height(f.id) > MAX_NOTE_DEPTH) return say(T.nfTooDeep);
  if (to) nfClosed.delete(to);
  const saved = await saveNoteCats(noteCatList().map((x) => (x.id === f.id ? { ...x, parent: to ?? undefined } : x)));
  if (saved) say(T.nfFolderMoved(f.name, to ? noteCatPath(to) : ""));
});

/** 主窗口里的「新笔记」「记一条笔记」：在笔记本里直接写（快速记笔记小窗口留给快捷键和托盘）。
 * 正在按分类筛的话，新笔记就放在那个分类里；什么都没写就走开，不会留下空笔记 */
function newNoteHere() {
  if (S.editing) finishEdit();
  S.q = "";
  $<HTMLInputElement>("#nb-search").value = "";
  const cat = S.nCat !== "all" && S.nCat !== "none" ? S.nCat : null;
  freshNote = newNote({ tag: cat });
  go("notes");
  document.querySelector<HTMLElement>("#ne-title")?.focus();
}
$("#new-note").onclick = newNoteHere;

/** 列表里一条笔记下面的小图标：有提醒、有图片、有表格、有文件 */
function noteIcons(n: Note) {
  const rem = !!n.reminder_id || S.reminders.some((r) => r.note_uid === n.uid && !r.done);
  const ico = (on: boolean, ic: IconName, tip: string) => (on ? `<span title="${tip}">${I(ic)}</span>` : "");
  return (
    ico(rem, "bell", T.hasRem) +
    ico(/!\[[^\]]*\]\(att:/.test(n.body), "image", T.hasImg) +
    ico(/^\s*\|.*\|\s*$/m.test(n.body), "table", T.hasTable) +
    ico(/(?<!!)\[[^\]]*\]\(att:/.test(n.body), "paperclip", T.hasFile)
  );
}

// 笔记列表「完整 / 只看标题」（需求-1.x 第 42.4 节）：每台电脑各记各的，存在这个窗口的 localStorage 里
const NB_LOOK = "nb-look";
let nbTitles = false;
try {
  nbTitles = localStorage.getItem(NB_LOOK) === "titles";
} catch {
  /* 读不到就用完整的 */
}
$("#nb-look").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-nblook]");
  if (!b) return;
  nbTitles = b.dataset.nblook === "titles";
  try {
    localStorage.setItem(NB_LOOK, b.dataset.nblook!);
  } catch {
    /* 存不了就只管这一次 */
  }
  renderNotes();
});

function renderNotes() {
  renderNoteCats();
  if (S.view === "notes") renderFolders();
  $$("#nb-look [data-nblook]").forEach((b) => b.setAttribute("aria-pressed", String((b.dataset.nblook === "titles") === nbTitles)));
  const q = S.q.trim();
  const ql = q.toLowerCase();
  const list = filteredNotes();
  $("#nb-count").textContent = q ? T.found(list.length) : S.notes.length ? T.notesN(list.length) : "";
  // 搜的时候要看正文里搜到的那段，照旧完整显示
  $("#nb-items").classList.toggle("titles", nbTitles && !q);
  if (!freshNote && !(S.editing && edNote?.id === S.noteId) && list.length && !list.some((n) => n.id === S.noteId)) S.noteId = list[0].id;
  $("#nb-items").innerHTML = list.length
    ? list
        .map((n) => {
          const inBody = !!q && !n.title.toLowerCase().includes(ql);
          const cat = noteCatDef(n.tag);
          const text = snippet(n.body, q, 80);
          // 只有图片的：显示前三张小图
          const pics = q || n.body.replace(/!\[[^\]]*\]\(att:[\w.-]+\)/g, "").trim() ? [] : noteImages(n.body).slice(0, 3);
          return `<button class="nbi${n.id === S.noteId && !freshNote ? " on" : ""}" data-nid="${n.id}" draggable="true" ${cat ? `style="${tagColor(cat.color)}"` : ""} title="${T.dblOpen}">
            <b>${cat ? `<span class="sq" title="${esc(cat.name)}"></span>` : ""}<span class="tt">${highlight(esc(n.title || T.blankNote), q)}</span>${n.pinned_at ? I("pin", "pin") : ""}</b>
            ${pics.length ? `<span class="nbpics">${pics.map((f) => `<img src="${esc(attachmentSrc(f))}" alt="" loading="lazy">`).join("")}</span>` : `<small class="${inBody ? "hit" : ""}">${text || T.blankNote}</small>`}
            <span class="mt">${ago(n.updated_at)}${noteIcons(n)}</span></button>`;
        })
        .join("")
    : q
      ? emptyHtml("normal", T.notFound(mascotOn()), "", "nb-q")
      : (S.nCat !== "all" && S.notes.length
        ? `<p class="none">${T.catEmpty}</p>`
        : emptyHtml("normal", T.nbEmpty, T.nbEmptySub(S.settings?.hk_qnote ? hotkeyText(S.settings.hk_qnote) : ""), "nb-empty"));
  // 右边：只在看着笔记本时才放编辑器
  if (S.view === "notes") {
    if (S.editing) syncOpenNote();
    else renderNoteDoc();
  }
  $$<HTMLElement>("#nb-items [data-nid]").forEach((x) => x.classList.toggle("pick", pickN.has(Number(x.dataset.nid))));
}

/** 只看笔记时点了表格上的「格子编辑」：改完写回这张表格（第 n 张）。开着单独窗口的，那边会收到修改 */
function gridFromDoc(n: number) {
  const ctx = noteTableCtx();
  const t = ctx && findTables(ctx.body())[n];
  if (!ctx || !t) return;
  const lines = ctx.body().split("\n");
  const old = lines.slice(t.start, t.start + t.lines);
  openTableGrid({
    lines: old,
    onDone: async (next) => {
      // 改的时候正文可能变了：还是第 n 张、内容也没变才写回
      const body = ctx.body().split("\n");
      const now = findTables(body.join("\n"))[n];
      if (!now || body.slice(now.start, now.start + now.lines).join("\n") !== old.join("\n")) return say(T.tableChanged);
      body.splice(now.start, now.lines, ...next);
      await ctx.save(body.join("\n")).catch((err) => say(T.notSaved(errText(err))));
      renderNoteDoc();
    },
  });
}

/** 正在看的这条笔记里的表格怎么重画、怎么保存 */
function noteTableCtx(): TableCtx | null {
  const n = S.notes.find((x) => x.id === S.noteId);
  if (!n) return null;
  const cur = () => S.notes.find((x) => x.id === n.id) ?? n;
  return {
    uid: n.uid,
    body: () => cur().body,
    render: renderNoteDoc,
    save: async (body) => {
      const saved = await api.saveNote({ ...cur(), body });
      Object.assign(cur(), saved);
    },
    toast: (m: string) => say(m),
  };
}

/** 右边那一栏：点进去就能改（U7，没有单独的查看 / 编辑状态，自动保存）。
 *  这条笔记开着单独的窗口时，这里只看（排好版的），免得两边互相覆盖 */
function renderNoteDoc() {
  const doc = $("#nb-doc");
  // 表格里改到一半的一行，重画后还在
  if (doc.dataset.uid) captureDrafts(doc, doc.dataset.uid);
  if (S.editing) finishEdit();
  const n = freshNote ?? S.notes.find((x) => x.id === S.noteId);
  doc.dataset.uid = "";
  if (!n || (!freshNote && !filteredNotes().some((x) => x.id === n.id))) {
    doc.innerHTML = S.notes.length ? `<p class="doc-none">${T.pickNote}</p>` : "";
    return;
  }
  if (n.id && S.noteWins.has(n.id)) {
    doc.dataset.uid = n.uid;
    doc.innerHTML = `<div class="winnote">${I("app-window")}<span>${T.inWindow}</span><button class="btn sm" data-nact="win">${T.goWindow}</button></div>
      <h4 class="rtitle">${highlight(esc(n.title || T.blankNote), S.q.trim())}</h4>
      <div class="dmd">${n.body.trim() ? renderMd(n.body, S.q.trim(), undefined, tableStates(n.uid)) : `<p class="doc-none">${T.blankNote}</p>`}</div>`;
    return;
  }
  // 新笔记直接写；别的平时只看，双击或点「编辑」才改
  if (n === freshNote || (n.id && editNoteId === n.id)) mountEditor(n);
  else mountView(n);
}

/** 待办后面：以前设过提醒的显示时间（点了改）；不再新设（需求-1.x 第 47.1 节：笔记和待办分开，真要跟进的「转成待办」） */
function todoExtra(n: Note) {
  return (t: { line: number; text: string }) => {
    const r = todoReminder(n, t.text);
    return r && !r.done ? `<button class="tag" style="--c:var(--accent)" data-todo-open="${r.id}" title="${T.editRem}">${I("bell")}${isPaused(r) ? "已暂停" : timeCol(fireAt(r), true)}</button>` : "";
  };
}

/** 只看：排好版的样子，能勾待办、设提醒、点链接、切表格的看法、复制；双击、点「编辑」、按回车进编辑 */
function mountView(n: Note) {
  const doc = $("#nb-doc");
  const switched = doc.dataset.view !== String(n.id);
  const keep = switched ? 0 : doc.scrollTop;
  noteEd?.destroy();
  noteEd = null;
  S.editing = false;
  session = new NoteSession(n);
  pendingSave = false;
  edNote = n;
  edTag = n.tag;
  savedBody = n.body;
  savedTitle = n.title;
  conflict = null;
  lightTools = () => {};
  doc.dataset.uid = n.uid;
  doc.dataset.view = String(n.id);
  const mine = jump?.id === n.id ? jump : null;
  const q = S.q.trim() || mine?.q || "";
  // 换到另一篇、或者刚从搜索点进来：滚到正文里第一处搜到的（只在标题里搜到的就停在最上面）
  const seek = !!q && (switched || (mine !== null && !mine.done));
  if (mine) mine.done = true;
  doc.innerHTML = `
    <div class="ed-bar view" id="ne-bar">${viewTools(n)}<span class="sp"></span><span class="saved" id="ne-state"></span><button class="btn sm" id="ne-tidy" data-nact="tidy">${I("sparkles")}${TN.aiButton}</button><button class="btn sm pri" data-nact="edit" title="${TN.editTip}">${I("pencil")}${TN.edit}</button><button class="btn sm ghost icon" data-nact="more" title="${TN.more}" aria-label="${TN.more}">${I("ellipsis")}</button></div>
    <div class="ntitle rd" data-ln="-1" title="${TN.editTip}">${highlight(esc(n.title || T.blankNote), q)}</div>
    <div class="meta" id="ne-meta"></div>
    <div class="dmd ne-view" id="ne-view" tabindex="0" title="${TN.editTip}">${n.body.trim() ? renderMd(n.body, q, todoExtra(n), tableStates(n.uid)) : `<p class="doc-none" data-ln="0">${TN.viewEmpty}</p>`}</div>`;
  tidyReady();
  drawMeta();
  doc.scrollTop = keep;
  if (seek) requestAnimationFrame(() => doc.querySelector("#ne-view mark")?.scrollIntoView({ block: "center" }));
}

/** 进编辑：at 是双击的那一行（-1 是标题） */
function enterEdit(at?: { line: number; word?: string }) {
  const n = edNote ?? S.notes.find((x) => x.id === S.noteId);
  if (!n || !n.id) return;
  editNoteId = n.id;
  editAt = at ?? null;
  renderNoteDoc();
}

/** 改完回去看：先存好，用刚写的内容画（不等存完的通知） */
function leaveEdit() {
  const n = edNote;
  if (!n || !noteEd) return;
  const title = $<HTMLInputElement>("#ne-title").value;
  const body = noteEd.value;
  finishEdit();
  editNoteId = null;
  if (!n.id) return renderNoteDoc();
  mountView({ ...n, title, body, tag: edTag });
}

/** 笔记右上角 ⋯：置顶、在单独的窗口里编辑、格式化、快捷键、删除（能撤销） */
/** 只看时左边那两个常用的（需求-1.x 第 47.2 节，作者 12-04 要的）：置顶、单独窗口。编辑时那里是格式工具栏，这两样在「⋯」里。
 *  「转成待办」不放这里，太容易误点（作者 12-04 定），照旧在「⋯」里 */
function viewTools(n: Note) {
  if (!n.id) return "";
  const b = (act: string, ic: IconName, tip: string, on = false) => `<button class="btn sm ghost icon${on ? " on" : ""}" data-nact="${act}" title="${esc(tip)}" aria-label="${esc(tip)}"${on ? ' aria-pressed="true"' : ""}>${I(ic)}</button>`;
  return `<span class="vtools">${b("pin", "pin", n.pinned_at ? T.unpin : T.pin, !!n.pinned_at)}${b("win", "app-window", T.openWindow)}</span>`;
}

function noteMenu(btn: HTMLElement, n: Note) {
  const linked = n.reminder_id ? S.reminders.find((r) => r.id === n.reminder_id) : undefined;
  // 只看时置顶、单独窗口已经摆在左边了，「⋯」里不重复
  const viewing = !noteEd;
  menu.innerHTML = `${n.id && !viewing ? `<button class="mi" data-nm="pin">${I("pin")}${n.pinned_at ? T.unpin : T.pin}</button><button class="mi" data-nm="win">${I("app-window")}${T.openWindow}</button>` : ""}
    ${n.id ? (linked ? `<button class="mi" data-nm="rem">${I("bell")}${TN.remEdit}</button>` : `<button class="mi" data-nm="totodo" title="${TN.toTodoTip}">${I("list-todo")}${T.m.toTodo}</button>`) : ""}
    <button class="mi" data-nm="fmt" title="${TN.fmtTip}">${I("wand-sparkles")}${TN.fmt}<kbd>Shift Alt F</kbd></button>
    <button class="mi" data-nm="keys">${I("keyboard")}${TN.keys}</button>
    ${n.id ? `<div class="msep"></div><button class="mi danger" data-nm="del">${I("trash-2")}${T.del}</button>` : ""}`;
  placeMenu(btn);
  menu.onclick = async (e) => {
    const m = (e.target as HTMLElement).closest<HTMLElement>("[data-nm]")?.dataset.nm;
    if (!m) return;
    closeMenu();
    if (m === "pin") {
      await api.pinNote(n.id, !n.pinned_at).catch((err) => say(errText(err)));
      say(n.pinned_at ? T.unpinned : T.pinnedNow);
    } else if (m === "win") openNoteWindow(n.id);
    // 以前关联过的待办：照旧能打开；没关联的「转成待办」（搬过去，需求-1.x 第 47.1 节）
    else if (m === "rem" && linked) openViewer(linked);
    else if (m === "totodo") void noteToTodo(n); else if (m === "fmt") {
      if (!noteEd) enterEdit();
      noteEd?.format();
    }
    else if (m === "keys") showKeys();
    else {
      dropEdit();
      await api.deleteNote(n.id).catch((err) => say(errText(err)));
      say(T.deletedToTrash, () => api.trashAction("note", n.id, "restore"));
    }
  };
}

/** 编辑器的快捷键一览 */
function showKeys() {
  const box = $("#dlg");
  box.innerHTML = `<div class="dialog"><h4>${TN.keys}</h4><ul class="keys">${EDIT_KEYS.split("\n").map((k) => `<li>${esc(k)}</li>`).join("")}</ul><div class="acts"><button class="btn pri" data-dlg="no">${T.close}</button></div></div>`;
  box.hidden = false;
  box.onclick = (e) => {
    if (e.target === box || (e.target as HTMLElement).closest("[data-dlg]")) box.hidden = true;
  };
}

// ---------- 笔记里的待办 ----------

/** 这条待办设过的提醒（同一条笔记、同一行字） */
const todoReminder = (n: Note, text: string) => S.reminders.find((r) => r.note_uid === n.uid && r.todo === text);

/** 勾上 / 取消一条待办。设过提醒的，提醒也跟着完成 / 取消完成（笔记那一行由提醒那边改） */
async function toggleTodo(n: Note, line: number) {
  const t = todos(n.body).find((x) => x.line === line);
  if (!t) return;
  const r = todoReminder(n, t.text);
  if (r && !isRecurring(r.repeat) && r.done === t.done) {
    await api.reminderAction(r.id, t.done ? "undo" : "done");
    if (!t.done) say(T.todoAndRem);
    return;
  }
  await api.saveNote({ ...n, body: setTodo(n.body, line, !t.done) });
}

function setTodoReminder(n: Note, line: number) {
  const t = todos(n.body).find((x) => x.line === line);
  if (t) openEditor(newReminder({ title: t.text, note_uid: n.uid, todo: t.text }));
}

/** 到待办页「没定时间」那一组（在「还没做的」最下面）：收起着的展开，滚过去 */
function showUndated() {
  S.rMode = "todo";
  S.rTag = null;
  localStorage.removeItem(UNDATED_SHUT);
  go("reminders");
  requestAnimationFrame(() => $("#grp-undated")?.scrollIntoView({ block: "start", behavior: "smooth" }));
}

/** 笔记正文和待办页里：勾选框、设提醒、改提醒 */
async function todoClick(e: Event) {
  const el = e.target as HTMLElement;
  if (el.closest(".cm-editor")) return;
  const box = el.closest<HTMLElement>("[data-box], [data-tbox]");
  const set = el.closest<HTMLElement>("[data-todo-set]");
  const open = el.closest<HTMLElement>("[data-todo-open]");
  const noteOf = (id: string | undefined) => S.notes.find((x) => x.id === Number(id));
  if (box) {
    const n = box.dataset.tbox ? noteOf(box.dataset.tbox) : S.notes.find((x) => x.id === S.noteId);
    const line = Number(box.dataset.box ?? box.dataset.line);
    if (box.dataset.tbox) box.classList.add("on");
    if (n) await toggleTodo(n, line).catch((err) => say(errText(err)));
  } else if (set) {
    const n = noteOf(set.dataset.todoSet);
    if (n) setTodoReminder(n, Number(set.dataset.line));
  } else if (open) {
    const r = S.reminders.find((x) => x.id === Number(open.dataset.todoOpen));
    if (r) openEditor(structuredClone(r));
  } else return;
  e.stopPropagation();
}
$("#rem-groups").addEventListener("click", todoClick);
// 只看的那种（开着单独窗口时）里的表格
$("#nb-doc").addEventListener("input", (e) => {
  const ctx = !S.editing && noteTableCtx();
  if (ctx) tableInput(e.target as HTMLElement, ctx);
});
$("#nb-doc").addEventListener("keydown", (e) => {
  const ctx = !S.editing && noteTableCtx();
  if (ctx) tableKey(e, ctx);
});
$("#nb-doc").addEventListener("click", todoClick);
// 只看时：双击进编辑，光标落在双击的那一行、那个词前面；按回车也进编辑
$("#nb-doc").addEventListener("dblclick", (e) => {
  if (S.editing || !edNote) return;
  const el = e.target as HTMLElement;
  if (el.closest("button, a, input, textarea, .tblock, [data-att], [data-file]")) return;
  const blk = el.closest<HTMLElement>("[data-ln]");
  if (!blk && !el.closest("#ne-view")) return;
  const word = window.getSelection()?.toString().trim() || undefined;
  window.getSelection()?.removeAllRanges();
  enterEdit({ line: blk ? Number(blk.dataset.ln) : 0, word });
});
$("#nb-doc").addEventListener("keydown", (e) => {
  if (S.editing || !edNote || e.key !== "Enter" || e.isComposing) return;
  if ((e.target as HTMLElement).closest("#ne-view")) {
    e.preventDefault();
    enterEdit();
  }
});

/** 来自快捷框、组件等明确目标的跳转，不沿用笔记本上次的搜索条件或多选。 */
function openNoteLocation(tag: string | null, id = 0, find = "") {
  if (S.editing) finishEdit();
  clearPicks();
  const { folder, parents } = noteDestination(tag);
  S.nCat = id ? folder : tag ?? "all";
  const before = nfClosed.size;
  for (const parent of parents) nfClosed.delete(parent);
  if (nfClosed.size !== before) saveClosed();
  if (id !== S.noteId || find.trim()) editNoteId = null;
  jump = find.trim() ? { id, q: find.trim(), done: false } : null;
  S.noteId = id;
  freshNote = null;
  S.q = "";
  $<HTMLInputElement>("#nb-search").value = "";
  go("notes");
  document.querySelector<HTMLElement>("#side-folders .nfr.on")?.scrollIntoView({ block: "nearest" });
  if (id) document.querySelector<HTMLElement>("#nb-items .nbi.on")?.scrollIntoView({ block: "nearest" });
  else $("#nb-items").scrollTop = 0;
}

/** find 只在正文中定位，不把笔记本列表重新筛掉。 */
function openNote(id: number, find = "") {
  const target = S.notes.find(n => n.id === id);
  if (!target) return say(TN.openMissing);
  openNoteLocation(target.tag, id, find);
}

// 快速笔记刚保存就转到主窗口时，列表可能还没读完。迟到的请求不能盖掉下一次导航或编辑。
let noteRequest = 0;
async function openExternalNote(id: number, find = "") {
  const request = ++noteRequest;
  if (!S.notes.some(n => n.id === id)) {
    try {
      const note = await api.getNote(id);
      if (request !== noteRequest || !drawer.hidden) return;
      if (!S.notes.some(n => n.id === id) && note?.id === id && !note.deleted_at) S.notes.unshift(note);
    } catch (e) {
      if (request === noteRequest) say(errText(e));
      return;
    }
  }
  openNote(id, find);
}

$("#nb-search").addEventListener("input", (e) => {
  S.q = (e.target as HTMLInputElement).value;
  if (S.editing) finishEdit();
  freshNote = null;
  renderNotes();
});
// 单击打开（右边直接能改），双击在单独的窗口里编辑。第一下单击会重画列表，所以不用 dblclick（落在被换掉的元素上收不到），看点击次数
$("#nb-items").addEventListener("click", (e) => {
  const see = (e.target as HTMLElement).closest<HTMLElement>("[data-ncat]");
  if (see) {
    S.nCat = see.dataset.ncat!;
    return renderNotes();
  }
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-nid]");
  if (!b) return;
  const id = Number(b.dataset.nid);
  // Ctrl / Shift 点：多选（需求-1.x 第 47.2 节）
  if (e.ctrlKey || e.metaKey || e.shiftKey) {
    if (!pickN.size && S.noteId && S.noteId !== id) pickN.add(S.noteId);
    pickRange(pickN, id, anchorN || S.noteId || id, noteOrder(), e.shiftKey);
    anchorN = id;
    return paintPicks();
  }
  clearPicks();
  anchorN = id;
  if (e.detail >= 2) return openNoteWindow(id);
  if (id === S.noteId && !freshNote && S.editing) return;
  if (S.editing) finishEdit();
  if (id !== S.noteId) editNoteId = null;
  if (jump?.id !== id) jump = null;
  S.noteId = id;
  freshNote = null;
  renderNotes();
});

/** 在单独的窗口里编辑：这里正在改这条的话先存好，换成只看 */
async function openNoteWindow(id: number) {
  if (convertingNote) return;
  if (edNote?.id === id && (!(await flushActive()) || edNote?.id !== id)) return;
  if (!(await writes.waitForNote(id))) return say("请先处理未保存的笔记");
  if (edNote?.id === id) {
    if (pendingSave || conflict) return say("这篇笔记刚刚有修改，请再打开一次");
    finishEdit();
    S.noteWins.add(id);
    renderNoteDoc();
  }
  try {
    await api.openNoteWindow(id);
    if (!(await api.noteWindows()).includes(id)) throw Error("独立窗口没有打开");
  } catch (err) {
    S.noteWins.delete(id);
    if (S.noteId === id && !S.editing) renderNoteDoc();
    say(T.notOpened(errText(err)));
  }
}

// ---------- 右边的编辑器（lib/editor.ts，和单独的笔记窗口同一个），自动保存 ----------

/** 正在右边改的笔记；新笔记第一次存之前 id 是 0 */
let edNote: Note | null = null;
let noteEd: NoteEditor | null = null;
/** 点了「新笔记」、还没存的那条 */
let freshNote: Note | null = null;
/** 正在改的是哪条笔记（双击、点「编辑」进来的）；别的笔记、没进编辑时右边只看排好版的 */
let editNoteId: number | null = null;
/** 进编辑时光标放在哪（双击的那一行、那个词；-1 是标题） */
let editAt: { line: number; word?: string } | null = null;
/** 从搜索打开的笔记：正文里标出搜的字，第一次画出来时滚到第一处（done 了就只标不滚）；点了别的笔记就不要了 */
let jump: { id: number; q: string; done: boolean } | null = null;
/** 上次存进去的：数据变了时拿它判断是不是别处改的、这里有没有没存的修改 */
let savedBody = "";
let savedTitle = "";
/** 分类：这里选的（还没存） */
let edTag: Tag | null = null;
let pendingSave = false;
/** 别处也改了、还没选用哪一版：先不自动保存，免得不等选就盖掉那边的 */
let conflict: Note | null = null;
let lightTools: (on: Set<string>) => void = () => {};

/** 工具栏右边「已保存」那一小块 */
function setState(text: string, kind: "" | "bad" | "typing" = "") {
  const el = document.querySelector<HTMLElement>("#ne-state");
  if (!el) return;
  el.innerHTML = text ? `${I("check")}${esc(text)}` : "";
  el.className = "saved" + (kind ? " " + kind : "");
}

let session: NoteSession | null = null;
const writes = new NoteWrites(recovery);
const inserting = new Set<Promise<void>>();

// 切页后仍可重试或复制。失败的快照只留在本窗口内存，不把私密正文写进宿主电脑。
function recovery() {
  document.getElementById("note-recovery")?.remove();
  const first = writes.failed.entries().next().value;
  if (!first) return;
  const [key, entry] = first;
  const box = document.createElement("div");
  box.id = "note-recovery";
  box.className = "banner warn";
  box.setAttribute("role", "alert");
  box.innerHTML = `<div><b>还有 ${writes.failed.size} 篇笔记未保存</b>${esc(entry.draft.title || T.blankNote)} · ${esc(entry.reason)}</div>
    <button class="btn sm pri">重试</button><button class="btn sm">复制原文</button><button class="btn sm">放弃</button>`;
  document.body.append(box);
  const [retry, copy, discard] = box.querySelectorAll("button");
  retry.onclick = async () => {
    if (writes.busy(key)) return;
    retry.disabled = true;
    if (session === key) await saveNote();
    else await entry.retry();
    retry.disabled = false;
  };
  copy.onclick = () => {
    const current = session === key && noteEd;
    const text = current ? [$<HTMLInputElement>("#ne-title").value, current.value] : [entry.draft.title, entry.draft.body];
    void copyText(text.join("\n\n")).then(() => say("已复制"), () => say("复制失败，请重试"));
  };
  discard.onclick = () => {
    if (writes.busy(key)) return;
    if (discard.textContent !== "确认放弃") { discard.textContent = "确认放弃"; return; }
    if (session === key && session) {
      const base = session.base;
      pendingSave = false;
      if (noteEd) mountEditor(base);
      else mountView(base);
    }
    writes.forget(key);
  };
}

async function flushActive() {
  await Promise.all([...inserting]);
  const key = session;
  if (!key) return !pendingSave;
  await writes.wait(key);
  if (key !== session || conflict) return false;
  if (pendingSave && !(await saveNote())) return false;
  return (await writes.wait(key)) && key === session && !pendingSave && !conflict;
}
onEditorFlush(async () => !convertingNote && !drawer.inert && await flushActive() && await writes.wait());

function saveNote(o: { force?: boolean; even?: boolean } = {}): Promise<boolean> {
  const key = session;
  const n = edNote;
  if (!key || !n || (conflict && !o.force)) return Promise.resolve(false);
  const title = noteEd ? $<HTMLInputElement>("#ne-title").value : savedTitle;
  const body = noteEd ? noteEd.value : savedBody;
  const tag = edTag;
  pendingSave = false;
  if (!writes.busy(key) && !o.even && !o.force) {
    if ((!n.id && !title.trim() && !body.trim()) ||
        (n.id && body === savedBody && title === savedTitle && tag === n.tag)) {
      writes.forget(key);
      setState(TN.saved);
      return Promise.resolve(true);
    }
  }
  // 在首次 await 之前取快照。队列中的下一次保存要使用前一次返回的 id 和版本。
  const draft = { ...n, title, body, tag };
  return writes.enqueue(key, draft, async () => {
    try {
      const saved = await key.commit(draft, api.saveNote);
      if (key !== session) return;
      edNote = saved;
      savedBody = body;
      savedTitle = title;
      if (!n.id) {
        S.noteId = saved.id;
        freshNote = null;
        editNoteId = saved.id;
      }
      if (pendingSave && noteEd && noteEd.value === body && $<HTMLInputElement>("#ne-title").value === title && edTag === tag)
        pendingSave = false;
      if (!pendingSave) setState(TN.saved);
    } catch (e) {
      const fresh = key.base.id ? await api.getNote(key.base.id).catch(() => null) : null;
      if (key === session) {
        pendingSave = true;
        if (noteEd && fresh && (fresh.body !== key.base.body || fresh.title !== key.base.title || fresh.tag !== key.base.tag))
          showConflict(fresh);
        else setState(TN.saveFail(errText(e)), "bad");
      }
      throw e;
    }
  });
}
const saveLater = debounce(() => {
  if (pendingSave && !$("#nb-doc").inert) void saveNote();
}, 600);

function touch() {
  pendingSave = true;
  setState(TN.saving, "typing");
  saveLater();
}

/** 两边都改了：问用哪一版，选之前不自动保存 */
function showConflict(fresh: Note) {
  conflict = fresh;
  setState(TN.pickFirst, "bad");
  const bar = $("#ne-conf");
  bar.innerHTML = `${I("triangle-alert")}<div><b>${esc(TN.conflict)}</b>${esc(T.conflictSub)}</div><button class="btn sm" data-cf="theirs">${TN.useTheirs}</button><button class="btn sm pri" data-cf="mine">${TN.keepMine}</button>`;
  bar.hidden = false;
}

/** 分类、改过的时间、置顶、关联提醒 */
function drawMeta() {
  const n = edNote;
  const box = document.querySelector<HTMLElement>("#ne-meta");
  if (!n || !box) return;
  const cat = noteCatDef(edTag);
  const linked = n.reminder_id ? S.reminders.find((r) => r.id === n.reminder_id) : undefined;
  box.innerHTML = [
    // 没有笔记分类时也放：菜单里能直接加一个
    `<button type="button" class="${cat ? "tag" : "tag nocat"}" data-nact="cat" style="${cat ? tagColor(cat.color) : ""}" title="${TN.catTip}" aria-haspopup="menu">${cat ? esc(noteCatPath(cat.id)) : `${I("plus")}${TN.noCat}`}</button>`,
    n.id ? `<span>${esc(TN.edited(ago(n.updated_at)))}</span>` : "",
    n.pinned_at ? `<span>${I("pin")}${T.pinned}</span>` : "",
    linked ? `<button type="button" class="lnk" data-nact="rem" title="${T.editRem}">${I("bell")}${esc(TN.linked(`${isPaused(linked) ? "已暂停" : whenShort(fireAt(linked))} ${linked.title}`))}</button>` : "",
  ].join("");
}

// 没填 AI Key 时「让 AI 整理」灰着，鼠标停上去说去哪填
function tidyReady() {
  const b = document.querySelector<HTMLButtonElement>("#ne-tidy");
  if (!b) return;
  b.classList.toggle("off", !S.settings?.ai_key);
  b.title = S.settings?.ai_key ? "" : TN.aiNoKey;
}

function mountEditor(n: Note) {
  noteEd?.destroy();
  session = new NoteSession(n);
  pendingSave = false;
  edNote = n;
  edTag = n.tag;
  savedBody = n.body;
  savedTitle = n.title;
  pendingSave = false;
  conflict = null;
  beforeTidy = tidyPending = null;
  const doc = $("#nb-doc");
  doc.dataset.uid = "";
  doc.innerHTML = `
    <div class="ed-bar" id="ne-bar"><span class="sp"></span><span class="saved" id="ne-state"></span><button class="btn sm" id="ne-tidy" data-nact="tidy">${I("sparkles")}${TN.aiButton}</button>${n.id ? `<button class="btn sm pri" data-nact="done" title="${TN.doneTip}">${I("check")}${TN.doneEdit}</button>` : ""}<button class="btn sm ghost icon" data-nact="more" title="${TN.more}" aria-label="${TN.more}">${I("ellipsis")}</button></div>
    <div class="banner warn" id="ne-conf" hidden></div>
    <div class="banner ok" id="ne-ai" hidden></div>
    <input id="ne-title" class="ntitle" value="${esc(n.title)}" placeholder="${TN.title}" aria-label="${TN.title}" autocomplete="off" spellcheck="false">
    <div class="meta" id="ne-meta"></div>
    <div class="ne" id="ne-body"></div>`;
  setState(n.id ? TN.autoSave : "");
  tidyReady();
  drawMeta();
  noteEd = createNoteEditor($("#ne-body"), n.body, {
    uid: n.uid || undefined,
    onChange: touch,
    onFiles: (files) => {
      const task = insertFiles(files);
      inserting.add(task);
      void task.finally(() => inserting.delete(task));
    },
    onMessage: (m) => say(m),
    todoReminder: (text) => {
      const r = edTodoRem(text);
      return r ? isPaused(r) ? "已暂停" : whenShort(fireAt(r)) : null;
    },
    onTodoRemind: (t, anchor) => void remindTodo(t.text, anchor),
    onTodoToggle: (t) => void todoToggled(t.text, t.done),
    onRemindText: (text, anchor) => void remindText(text, anchor),
    onCursor: (on) => lightTools(on),
    // 钉在上面的工具栏
    topMargin: 56,
    onEscape: () => leaveEdit(),
  });
  lightTools = fillToolbar($("#ne-bar"), () => noteEd);
  S.editing = true;
  const title = $<HTMLInputElement>("#ne-title");
  title.addEventListener("input", touch);
  title.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" && !e.isComposing) || e.key === "ArrowDown") {
      e.preventDefault();
      noteEd?.view.dispatch({ selection: { anchor: 0 } });
      noteEd?.focus();
    }
  });
  // 双击进来的：光标放到双击的地方（-1 是标题）；笔记本里正在搜：直接选中第一处，F3 接着找
  const at = editAt;
  editAt = null;
  const q = S.q.trim();
  if (at && at.line < 0) title.focus();
  else if (at) noteEd.placeAt(at.line, at.word);
  else if (q && n.id) noteEd.find(q);
  else if (n.id) noteEd.focus();
}

/** 收起右边的编辑器：没存的先存；还在冲突、没选用哪一版的，这里的内容另存一条冲突副本，两边都不丢 */
function finishEdit() {
  if (conflict && noteEd && session) {
    const copy = newNote({ title: TN.conflictCopy($<HTMLInputElement>("#ne-title").value || edNote?.title || ""), body: noteEd.value, tag: edTag });
    void writes.enqueue(session, copy, async () => { await api.saveNote(copy); });
  } else if (pendingSave) void saveNote();
  session = null;
  pendingSave = false;
  noteEd?.destroy();
  noteEd = null;
  edNote = null;
  conflict = null;
  lightTools = () => {};
  S.editing = false;
}

/** 不存了（笔记删掉了）直接收起 */
function dropEdit() {
  pendingSave = false;
  conflict = null;
  finishEdit();
}

/** 列表重画时：右边开着的这条在别处改了。这里没改过就直接换上，改过了就问用哪一版 */
function syncOpenNote() {
  const n = edNote;
  if (!n || (session && writes.busy(session))) return;
  // 只看的：换上最新的（别处改了、勾了待办）
  if (!noteEd) {
    const fresh = S.notes.find((x) => x.id === n.id);
    if (!fresh || S.noteWins.has(n.id)) return renderNoteDoc();
    if (fresh.body !== savedBody || fresh.title !== savedTitle || fresh.tag !== n.tag || fresh.pinned_at !== n.pinned_at || fresh.reminder_id !== n.reminder_id) mountView(fresh);
    else drawMeta();
    return;
  }
  noteEd.refresh();
  tidyReady();
  if (!n.id) return drawMeta();
  const fresh = S.notes.find((x) => x.id === n.id);
  if (!fresh || S.noteWins.has(n.id)) {
    // 别处删掉了，或者在单独的窗口里打开了
    if (!fresh && (pendingSave || conflict)) {
      setState("原笔记已删除，请复制内容或另存", "bad");
      return;
    }
    if (!fresh) dropEdit();
    return renderNoteDoc();
  }
  const tagUntouched = edTag === n.tag;
  if (tagUntouched) edTag = fresh.tag;
  edNote = { ...n, pinned_at: fresh.pinned_at, reminder_id: fresh.reminder_id, updated_at: fresh.updated_at, tag: tagUntouched ? fresh.tag : n.tag };
  if (session) session.base = edNote;
  drawMeta();
  if (fresh.body === savedBody && fresh.title === savedTitle) return;
  const title = $<HTMLInputElement>("#ne-title");
  if (fresh.body === savedBody) {
    // 只改了标题
    if (title.value === savedTitle) {
      savedTitle = title.value = fresh.title;
      edNote = { ...edNote, title: fresh.title };
      if (session) session.base = edNote;
    }
    return;
  }
  if (noteEd.value === savedBody && title.value === savedTitle) {
    edNote = { ...fresh };
    if (session) session.base = edNote;
    savedBody = fresh.body;
    savedTitle = title.value = fresh.title;
    noteEd.setValue(fresh.body);
    pendingSave = false;
    setState(TN.usedTheirs);
    return;
  }
  showConflict(fresh);
}

// ---------- 附件、待办和提醒（和单独的笔记窗口一样） ----------

async function insertFiles(files: File[]) {
  const target = noteEd;
  for (const f of files) {
    if (f.size > MAX_ATTACHMENT) {
      say(TN.tooBig(f.name));
      continue;
    }
    try {
      if (!edNote?.id && !(await saveNote({ even: true }))) return;
      const n = edNote;
      if (!n?.id || !noteEd || noteEd !== target) return;
      const image = f.type.startsWith("image/");
      const file = await api.saveAttachment(new Uint8Array(await f.arrayBuffer()), f.type, n.uid, image ? "" : f.name);
      const label = f.name.replace(/[[\]]/g, "_") || T.file;
      if (noteEd !== target) return;
      noteEd.insertLine(image ? `![](att:${file})` : `[${label}](att:${file})`);
    } catch (err) {
      say(TN.notSaved(f.name, errText(err)));
    }
  }
  noteEd?.focus();
}

/** 右边这条笔记里，这条待办设过的提醒；all：完成了的也算 */
const edTodoRem = (text: string, all = false) => S.reminders.find((r) => !!edNote?.uid && r.note_uid === edNote.uid && r.todo === text && (all || !r.done));

/** 待办后面的「设提醒」/ 提醒时间：打一句话设时间，设过的能改、能不提醒了 */
async function remindTodo(text: string, anchor: HTMLElement) {
  const r = edTodoRem(text);
  const res = await askRemind({ anchor, current: r });
  if (!res) return;
  try {
    if (res === "delete") {
      if (r) await api.deleteReminder(r.id);
      return void (r && say(TN.rpDeleted));
    }
    if (pendingSave || !edNote?.id) await saveNote({ even: true });
    const n = edNote;
    if (!n?.id) return;
    const base = r ?? newReminder({ title: text, note_uid: n.uid, todo: text });
    const saved = await api.saveReminder({ ...base, ...res.schedule, vague: !!res.item.guess });
    say(isPaused(saved) ? "已更新，仍然暂停" : TN.rpSaved(whenShort(saved.due_at)));
  } catch (err) {
    say(TN.notDone(errText(err)));
  }
}

/** 勾上 / 取消待办：设过提醒的，提醒跟着完成 / 取消完成。先存好，提醒那边就不会再去改这一行 */
async function todoToggled(text: string, done: boolean) {
  const r = edTodoRem(text, true);
  if (!r || isRecurring(r.repeat) || r.done === done) return;
  if (!(await saveNote())) return;
  try {
    await api.reminderAction(r.id, done ? "done" : "undo");
    if (done) say(TN.rpTodoDone);
  } catch (err) {
    say(TN.notDone(errText(err)));
  }
}

/** 选中的文字设成提醒：走随手记的理解（时间、周期、紧急），关联这条笔记 */
async function remindText(text: string, anchor: HTMLElement) {
  if (!text) return;
  const parsed = parseLocal(text, new Date(), S.devices).find(hasTime);
  const title = parsed?.type === "reminder" && parsed.title && text.includes(parsed.title) ? parsed.title : text;
  const res = await askRemind({ anchor, title, phrase: parsed ? text : "" });
  if (!res || res === "delete") return;
  try {
    if (pendingSave || !edNote?.id) await saveNote({ even: true });
    const n = edNote;
    if (!n?.id) return;
    const saved = await api.saveReminder(
      // 待办和笔记分开（需求-1.x 第 47.1 节）：记成一条普通待办，不再关联这篇笔记
      newReminder({
        title,
        ...res.schedule,
        urgent: res.item.urgent || !!parsed?.urgent,
        tag: res.item.tag ?? parsed?.tag ?? null,
        detail: res.item.detail || parsed?.detail || "",
        vague: !!res.item.guess,
      }),
    );
    say(TN.rpSaved(whenShort(saved.due_at)));
  } catch (err) {
    say(TN.notDone(errText(err)));
  }
}

// ---------- 让 AI 整理：整理完直接换上，上面一条「整理好了」能撤销；少了一大截的先问一句 ----------

let beforeTidy: { title: string; body: string } | null = null;
let tidyPending: { title: string; body: string } | null = null;

function showAiBar(kind: "ok" | "warn", title: string, sub: string, btns: string) {
  const bar = $("#ne-ai");
  bar.className = `banner ${kind}`;
  bar.innerHTML = `${I(kind === "ok" ? "sparkles" : "triangle-alert")}<div><b>${esc(title)}</b>${esc(sub)}</div>${btns}`;
  bar.hidden = false;
}

function applyTidy(r: { title: string; body: string }) {
  const title = $<HTMLInputElement>("#ne-title");
  if (!noteEd) return;
  beforeTidy = { title: title.value, body: noteEd.value };
  title.value = r.title;
  noteEd.setValue(r.body);
  touch();
  showAiBar("ok", TN.aiDone, ` · ${TN.aiDoneSub}`, `<button class="btn sm" data-ai="undo">${TN.aiUndo}</button><button class="btn sm ghost icon" data-ai="x" aria-label="${T.close}">${I("x")}</button>`);
}

async function tidyNote(btn: HTMLButtonElement) {
  const ed = noteEd;
  if (!ed) return;
  if (!ed.value.trim()) return say(TN.aiEmpty);
  if (!S.settings?.ai_key) return say(TN.aiNoKey);
  const ask = await askTidy(btn);
  if (ask === null) return;
  btn.disabled = true;
  btn.innerHTML = `<span class="spin"></span>${TN.aiBusy}`;
  $("#ne-ai").hidden = true;
  try {
    const r = await api.aiTidyNote($<HTMLInputElement>("#ne-title").value, ed.value, ask);
    if (noteEd !== ed) return;
    if (shrunkMuch(ed.value, r.body)) {
      tidyPending = r;
      showAiBar("warn", TN.aiShrunk, ` · ${TN.aiShrunkSub}`, `<button class="btn sm" data-ai="use">${TN.aiUse}</button><button class="btn sm ghost" data-ai="drop">${TN.aiDrop}</button>`);
    } else applyTidy(r);
  } catch (err) {
    say(TN.aiFail(errText(err)));
  } finally {
    btn.disabled = false;
    btn.innerHTML = `${I("sparkles")}${TN.aiButton}`;
  }
}

/** 笔记分类：一个小菜单 */
function catMenu(btn: HTMLElement) {
  const list = noteCatList();
  menu.innerHTML = `<button class="mi" data-cat="">${TN.catNone}</button>${list.map((c) => `<button class="mi" data-cat="${esc(c.id)}" style="--d:${noteCatDepth(c.id)}"><span class="tag" style="${tagColor(c.color)}">${esc(c.name)}</span>${c.id === edTag ? I("check") : ""}</button>`).join("")}${newCatButton("mi")}`;
  placeMenu(btn);
  const pick = (id: string | null) => {
    closeMenu();
    edTag = id;
    drawMeta();
    touch();
  };
  menu.onclick = (e) => {
    const el = e.target as HTMLElement;
    const nc = el.closest<HTMLElement>("[data-newcat]");
    // 加一个笔记分类，加好就用上
    if (nc)
      return openCatInput(
        nc,
        "note_cats",
        (t) => {
          setNoteCats([...noteCatList().filter((x) => x.id !== t.id), t]);
          pick(t.id);
        },
        (msg) => say(msg),
      );
    const mi = el.closest<HTMLElement>("[data-cat]");
    if (mi) pick(mi.dataset.cat || null);
  };
}

$("#nb-doc").addEventListener("click", async (e) => {
  const el = e.target as HTMLElement;
  const cf = el.closest<HTMLElement>("[data-cf]")?.dataset.cf;
  if (cf && conflict) {
    const fresh = conflict;
    conflict = null;
    if (session) {
      writes.forget(session);
      session.base = fresh;
    }
    $("#ne-conf").hidden = true;
    if (cf === "theirs") {
      edNote = fresh;
      edTag = fresh.tag;
      savedBody = fresh.body;
      savedTitle = $<HTMLInputElement>("#ne-title").value = fresh.title;
      noteEd?.setValue(fresh.body);
      pendingSave = false;
      setState(TN.usedTheirs);
    } else {
      // 保留我的：当作那边的已经看过了，存一次盖上去
      savedBody = fresh.body;
      await saveNote({ force: true });
    }
    return;
  }
  const ai = el.closest<HTMLElement>("[data-ai]")?.dataset.ai;
  if (ai) {
    if (ai === "undo" && beforeTidy && noteEd) {
      $<HTMLInputElement>("#ne-title").value = beforeTidy.title;
      noteEd.setValue(beforeTidy.body);
      beforeTidy = null;
      touch();
    } else if (ai === "use" && tidyPending) {
      applyTidy(tidyPending);
      tidyPending = null;
      return;
    }
    tidyPending = null;
    $("#ne-ai").hidden = true;
    return;
  }
  const b = el.closest<HTMLElement>("[data-nact]");
  if (!b) return;
  const n = edNote ?? S.notes.find((x) => x.id === S.noteId);
  switch (b.dataset.nact) {
    case "edit":
      enterEdit();
      break;
    case "done":
      leaveEdit();
      break;
    case "tidy": {
      // 只看时先进编辑（整理完要能撤销、能接着改）
      if (!noteEd) enterEdit();
      const t = document.querySelector<HTMLButtonElement>("#ne-tidy");
      if (t && noteEd) void tidyNote(t);
      break;
    }
    case "more":
      if (n) noteMenu(b, n);
      break;
    case "win":
      openNoteWindow(S.noteId);
      break;
    case "pin":
      if (n?.id) {
        await api.pinNote(n.id, !n.pinned_at).catch((err) => say(errText(err)));
        say(n.pinned_at ? T.unpinned : T.pinnedNow);
      }
      break;
    case "totodo":
      if (n?.id) void noteToTodo(n);
      break;
    case "cat":
      catMenu(b);
      break;
    case "rem": {
      const r = S.reminders.find((x) => x.id === n?.reminder_id);
      if (r) openViewer(r);
      break;
    }
  }
});

// ---------- 回收站（从 设置 → 数据 进来） ----------

function trashLeft(deletedAt: string) {
  const d = new Date(deletedAt.replace(" ", "T"));
  const left = TRASH_DAYS - Math.floor((Date.now() - d.getTime()) / 86400000);
  return left > 0 ? T.daysLeft(left) : T.goingSoon;
}

function renderTrash() {
  const items = [
    ...S.trash.reminders.map((r) => ({ kind: "reminder" as TrashKind, id: r.id, title: r.title, at: r.deleted_at ?? "", sub: T.trashRem(timeCol(r.due_at, true)) })),
    ...S.trash.notes.map((n) => ({ kind: "note" as TrashKind, id: n.id, title: n.title || T.blankNote, at: n.deleted_at ?? "", sub: T.trashNote })),
    ...S.trash.otps.map((o) => ({ kind: "otp" as TrashKind, id: o.id, title: o.name, at: o.deleted_at, sub: T.trashOtp(o.acct) })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  $<HTMLButtonElement>("#trash-empty").disabled = !items.length;
  const row = (it: (typeof items)[number]) => `<div class="it" data-kind="${it.kind}" data-id="${it.id}">
      <span class="ico">${I(it.kind === "reminder" ? "bell" : it.kind === "otp" ? "shield-check" : "file-text")}</span>
      <span class="t">${esc(it.title)}<small>${esc(it.sub)}</small></span>
      <span class="tm">${trashLeft(it.at)}</span>
      <span class="hacts"><button class="btn sm" data-tact="restore">${T.restore}</button><button class="btn sm ghost danger" data-tact="purge">${T.purge}</button></span></div>`;
  const tk = todayKey();
  const today = items.filter((x) => x.at.startsWith(tk));
  const older = items.filter((x) => !x.at.startsWith(tk));
  $("#trash-list").innerHTML = items.length
    ? (today.length ? grp(T.trashToday, today.map(row).join("")) : "") + (older.length ? grp(T.earlier, older.map(row).join("")) : "")
    : emptyHtml("happy", T.trashEmpty(mascotOn()), "", "trash");
}

$("#trash-list").addEventListener("click", async (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-tact]");
  const row = b?.closest<HTMLElement>("[data-kind]");
  if (!b || !row) return;
  const action = b.dataset.tact as "restore" | "purge";
  const kind = row.dataset.kind as TrashKind;
  if (action === "purge" && !armed(b, T.surePurge)) return;
  try {
    await api.trashAction(kind, Number(row.dataset.id), action);
    say(action === "purge" ? T.purged : kind === "reminder" ? T.restoredRem : kind === "otp" ? T.restoredOtp : T.restoredNote);
  } catch (err) {
    say(errText(err));
  }
});
$("#trash-back").onclick = () => go("settings");
$("#trash-empty").onclick = () => {
  const n = S.trash.reminders.length + S.trash.notes.length + S.trash.otps.length;
  confirmBox(T.emptyAsk, T.emptyWhy(n), T.purge, async () => {
    try {
      say(T.purgedN(await api.emptyTrash()));
    } catch (err) {
      say(errText(err));
    }
  });
};

/** 要确认的弹窗（U2：按钮写动作，不写「确定」） */
function confirmBox(title: string, text: string, goLabel: string, run: () => void) {
  const box = $("#dlg");
  box.innerHTML = `<div class="dialog" role="alertdialog" aria-labelledby="dlg-t"><h4 id="dlg-t">${esc(title)}</h4><p>${esc(text)}</p>
    <div class="acts"><button class="btn" data-dlg="no">${T.cancel}</button><button class="btn danger solid" data-dlg="go">${esc(goLabel)}</button></div></div>`;
  box.hidden = false;
  box.querySelector<HTMLElement>('[data-dlg="no"]')!.focus();
  box.onclick = (e) => {
    const a = (e.target as HTMLElement).closest<HTMLElement>("[data-dlg]")?.dataset.dlg;
    if (!a && e.target !== box) return;
    box.hidden = true;
    if (a === "go") run();
  };
}

// ---------- Ctrl K：笔记和提醒一起搜，在窗口中间弹出（样子同快捷框，搜法和快捷框里的 ? 一样） ----------

type Hit = { kind: "note"; n: Note } | { kind: "rem"; r: Reminder };
let hits: Hit[] = [];
let hitSel = 0;
const pal = $("#pal");
const palIn = $<HTMLInputElement>("#pal-in");

function openSearch() {
  closeMenu();
  pal.hidden = false;
  $("#pdim").hidden = false;
  palIn.value = "";
  hitSel = 0;
  renderSearch();
  palIn.focus();
}

function closeSearch() {
  pal.hidden = true;
  $("#pdim").hidden = true;
}

/** 标题和正文都找：笔记一组；提醒一组，没做完的在前、做完的在后 */
function findHits(q: string) {
  const ql = q.toLowerCase();
  const has = (...s: string[]) => s.some((x) => x.toLowerCase().includes(ql));
  const rems = S.reminders.filter((r) => has(r.title, r.detail));
  return {
    notes: S.notes.filter((n) => has(n.title, n.body)).slice(0, MAX_HITS),
    rems: [...rems.filter((r) => !r.done), ...rems.filter((r) => r.done)].slice(0, MAX_HITS),
  };
}

function renderSearch() {
  const q = palIn.value.trim();
  const res = $("#pal-res");
  if (!q) {
    // 还没打字：最近的几条笔记
    hits = S.notes.slice(0, 4).map((n): Hit => ({ kind: "note", n }));
    res.innerHTML = hits.length ? `<div class="lab">${T.recentTitle}</div>${hits.map((h, i) => hitRow(h, i, "")).join("")}` : `<p class="none">${T.searchTip}</p>`;
    return paintHits();
  }
  const { notes, rems } = findHits(q);
  hits = [...notes.map((n): Hit => ({ kind: "note", n })), ...rems.map((r): Hit => ({ kind: "rem", r }))];
  hitSel = Math.min(hitSel, Math.max(0, hits.length - 1));
  res.innerHTML = hits.length
    ? (notes.length ? `<div class="lab">${T.notesHit(notes.length)}</div>` + notes.map((n, i) => hitRow({ kind: "note", n }, i, q)).join("") : "") +
      (rems.length ? `<div class="lab">${T.remsHit(rems.length)}</div>` + rems.map((r, i) => hitRow({ kind: "rem", r }, notes.length + i, q)).join("") : "")
    : emptyHtml("normal", T.notFound(mascotOn()), "", "search");
  paintHits();
}

function hitRow(h: Hit, i: number, q: string) {
  if (h.kind === "note") {
    const n = h.n;
    return `<div class="r" data-hit="${i}"><span class="ic note">${I("file-text")}</span><div class="m"><b>${highlight(esc(n.title || T.blankNote), q)}</b><small>${snippet(n.body, q) || T.blankNote}</small></div><kbd>↵</kbd></div>`;
  }
  const r = h.r;
  const sub = [r.done ? T.doneWord : isPaused(r) ? "已暂停" : timeCol(fireAt(r), true), isRecurring(r.repeat) ? repeatLabel(r.repeat, r.due_at) : "", tagList().find((t) => t.id === r.tag)?.name ?? ""]
    .filter(Boolean)
    .join(" · ");
  return `<div class="r" data-hit="${i}"><span class="ic rem">${I(isRecurring(r.repeat) ? "repeat" : "bell")}</span><div class="m"><b>${highlight(esc(r.title), q)}</b><small>${esc(sub)}</small></div><kbd>↵</kbd></div>`;
}

function paintHits() {
  $$("#pal-res [data-hit]").forEach((el) => el.classList.toggle("sel", Number(el.dataset.hit) === hitSel));
  document.querySelector(`#pal-res [data-hit="${hitSel}"]`)?.scrollIntoView({ block: "nearest" });
}

function openHit(h: Hit | undefined) {
  if (!h) return;
  closeSearch();
  if (!leaveDrawer()) return;
  if (h.kind === "note") openNote(h.n.id, palIn.value);
  else {
    go("reminders");
    openEditor(structuredClone(h.r));
  }
}

palIn.addEventListener("input", () => {
  hitSel = 0;
  renderSearch();
});
palIn.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (!hits.length) return;
    hitSel = (hitSel + (e.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length;
    paintHits();
  } else if (e.key === "Enter" && !e.isComposing) {
    e.preventDefault();
    openHit(hits[hitSel]);
  }
});
$("#pal-res").addEventListener("click", (e) => {
  const r = (e.target as HTMLElement).closest<HTMLElement>("[data-hit]");
  if (r) openHit(hits[Number(r.dataset.hit)]);
});
$("#pdim").onclick = closeSearch;
$("#tsearch").onclick = openSearch;

// ---------- 顶上的横幅：新版本、同步出问题、快捷键被占、协议重大修改；一次只显示最要紧的一条 ----------

let hotkeyNotice: string | null = null;
/** 这次打开时点过 ✕ 的（同步、快捷键） */
const bannerOff = new Set<string>();

type Banner = { kind: string; cls: string; ic: IconName; title: string; text?: string; prog?: number; btns: string; x: boolean };

/** 协议的官网地址（「看看全文」）：现在生效的那版，有没生效的新版时页面顶上有链接过去（SITE.md 4.5） */
const TERMS_URL: Record<keyof TermsView, string> = {
  sync_terms: "https://dingmi.app/sync/terms/",
  terms: "https://dingmi.app/terms/",
  privacy: "https://dingmi.app/privacy/",
};
/** 横幅上现在是哪份协议的通知：点「知道了」时按它记下 */
let termsShown: { key: keyof TermsView; version: string } | null = null;

/** 协议重大修改的通知（需求-1.x 第 36.6 节）：每份每次只通知一次；叮咪同步服务协议只给开着叮咪同步的电脑 */
function termsBanner(): Banner | null {
  termsShown = null;
  const t = S.terms;
  if (!t) return null;
  const syncOn = !!S.sync?.official && S.sync.state !== "off";
  for (const key of ["sync_terms", "terms", "privacy"] as const) {
    const d = t[key];
    const n = d.notice;
    if (!n || (key === "sync_terms" && !syncOn)) continue;
    termsShown = { key, version: n.version };
    const name = T.bn.termsName[key];
    const btn = (a: string, label: string, pri = false) => `<button class="btn sm${pri ? " pri" : ""}" data-bn="${a}">${label}</button>`;
    return {
      kind: "terms",
      cls: "info",
      ic: "file-text",
      title: d.started ? T.bn.termsLive(name, n.effective) : T.bn.termsSoon(name, n.effective),
      text: `${n.summary}${/[。！？.!?]$/.test(n.summary) ? "" : "。"}${T.bn.termsWhatIf(key === "sync_terms", d.started)}`,
      btns: btn("terms-read", T.bn.termsRead) + btn("terms-ok", T.bn.termsOk, true),
      x: false,
    };
  }
  return null;
}

function pickBanner(): Banner | null {
  const u = S.update;
  const s = S.sync;
  const has = !!u?.version && u.state !== "idle";
  const btn = (a: string, label: string, pri = false) => `<button class="btn sm${pri ? " pri" : ""}" data-bn="${a}">${label}</button>`;
  const prog = u?.state === "downloading" ? pct(u) : undefined;
  if (portable && u && has && !u.dismissed) return { kind: "upd", cls: "info", ic: "download", title: "有新版便携包 " + u.version, text: "退出并备份后，只替换 dingmi-portable.exe，保留 data 和 portable.ini。", btns: btn("update", "下载便携包", true), x: true };
  if (u?.too_old && !portable) return { kind: "old", cls: "err", ic: "circle-alert", title: TOO_OLD, prog, btns: has && u.state !== "downloading" ? btn("update", u.state === "ready" ? T.bn.restart : T.bn.update, true) : "", x: false };
  if (u && has && (u.state === "downloading" || u.state === "ready") && !u.dismissed)
    return { kind: "upd", cls: "info", ic: "download", title: u.state === "ready" ? T.bn.ready(u.version!) : T.bn.downloading(u.version!, pct(u)), prog, btns: u.state === "ready" ? btn("update", T.bn.restart, true) : "", x: true };
  if (s && !portable && !bannerOff.has("sync")) {
    // 叮咪同步：数据删了、到期了、快到期了（需求-1.0 第 18.4 节），带「续费」
    const a = s.official ? s.account : null;
    if (s.official && s.refused === "deleted") return { kind: "sync", cls: "err", ic: "cloud-off", title: T.bn.deleted, text: T.bn.deletedWhy, btns: btn("renew", T.bn.renew, true), x: true };
    if (s.official && s.state === "expired")
      return { kind: "sync", cls: "err", ic: "cloud-off", title: T.bn.expired, text: T.bn.expiredWhy(a?.delete_on ?? null), btns: btn("renew", T.bn.renew, true), x: true };
    if (a && expiringSoon(a)) return { kind: "sync", cls: "warn", ic: "alarm-clock", title: T.bn.expiring(a.days_left ?? 0), btns: btn("renew", T.bn.renew), x: true };
    if (s.state === "locked") return { kind: "sync", cls: "warn", ic: "lock", title: T.bn.locked, btns: btn("sync", T.bn.unlock), x: true };
    if (s.state === "keys_lost") return { kind: "sync", cls: "warn", ic: "key-round", title: T.bn.keysLost, btns: btn("sync", T.bn.rejoin), x: true };
    if (s.state === "outdated") return { kind: "sync", cls: "warn", ic: "cloud-off", title: T.bn.outdated, btns: "", x: true };
    if (s.state === "offline" && s.kind === "folder") return { kind: "sync", cls: "warn", ic: "folder-x", title: T.bn.lost, text: T.bn.lostWhy, btns: btn("sync", T.bn.look), x: true };
  }
  if (hotkeyNotice && !bannerOff.has("hk")) return { kind: "hk", cls: "warn", ic: "triangle-alert", title: hotkeyNotice, btns: btn("keys", T.bn.toSettings), x: true };
  const terms = termsBanner();
  if (terms) return terms;
  if (u && has && !u.dismissed) {
    const line = u.notes?.split("\n").find((l) => l.trim())?.replace(/^[-*#\s]+/, "");
    return { kind: "upd", cls: u.error ? "warn" : "info", ic: "info", title: u.error ?? T.bn.newVer(u.version!), text: u.error ? undefined : line, btns: btn("notes", T.bn.notes) + btn("update", u.error ? T.bn.retry : T.bn.update, true), x: true };
  }
  return null;
}

function renderBanner() {
  const box = $("#banner");
  const b = pickBanner();
  box.hidden = !b;
  if (!b) return void (box.innerHTML = "");
  box.className = `banner ${b.cls}`;
  box.dataset.kind = b.kind;
  box.innerHTML = `${I(b.ic)}<div><b>${esc(b.title)}</b>${b.text ? `<span>${esc(b.text)}</span>` : ""}${b.prog !== undefined ? `<i class="prog"><i style="width:${b.prog}%"></i></i>` : ""}</div>${b.btns}${b.x ? `<button class="btn sm ghost icon" data-bn="x" title="${T.bn.close}" aria-label="${T.bn.close}">${I("x")}</button>` : ""}`;
}

$("#banner").addEventListener("click", (e) => {
  const a = (e.target as HTMLElement).closest<HTMLElement>("[data-bn]")?.dataset.bn;
  const kind = $("#banner").dataset.kind ?? "";
  if (a === "update") startUpdate();
  else if (a === "notes") showUpdateNotes();
  else if (a === "sync") openSettings("sync");
  else if (a === "renew") {
    // 续费：先到 设置 → 同步，再弹出填兑换码（数据删了的是走重新开通）
    openSettings("sync", "account");
    showRenew();
  }
  else if (a === "keys") openSettings("general", "hk_flash");
  else if (a === "terms-read" && termsShown) void api.openUrl(TERMS_URL[termsShown.key]).catch((err) => say(errText(err)));
  else if (a === "terms-ok" && termsShown) {
    // 知道了：记在这台电脑上，这次修改不再显示（先在这里拿掉，terms-changed 随后再来一份）
    const { key, version } = termsShown;
    if (S.terms) S.terms = { ...S.terms, [key]: { ...S.terms[key], notice: null } };
    void api.termsSeen(key, version).catch(() => {});
    renderBanner();
  }
  else if (a === "x") {
    // 新版本的 ✕：这个版本不再提示，出了更新的版本再提示；别的这次打开时不再提示
    if (kind === "upd") void api.updateDismiss();
    else bannerOff.add(kind);
    renderBanner();
  }
});

async function checkNotice() {
  hotkeyNotice = await api.hotkeyNotice().catch(() => null);
  renderBanner();
}

function renderUpdate() {
  renderBanner();
  renderAboutRows();
}

// ---------- 标题栏右边的同步状态：已同步（绿点）/ 正在同步（橘点）/ 出问题（红点） ----------

function renderTitleSync() {
  const s = S.sync;
  const box = $("#tsync");
  if (portable) {
    box.hidden = false;
    $("#tsync-text").textContent = "便携版 · 仅本地";
    box.title = "查看便携版数据位置和退出说明";
    return;
  }
  box.hidden = !s || s.state === "off";
  if (!s || s.state === "off") return;
  const soon = s.official && expiringSoon(s.account);
  const [cls, text] =
    s.official && s.refused === "deleted" ? ["bad", T.sy.deleted]
    : s.state === "expired" ? ["bad", T.sy.expired]
    : s.state === "online" && soon && !s.error ? ["warn", T.sy.expiring(s.account?.days_left ?? 0)]
    : s.state === "online" ? (s.error ? ["bad", T.sy.pushFail] : ["ok", T.sy.ok])
    : s.state === "offline" ? ["bad", s.kind === "folder" ? T.sy.noFolder : T.sy.offline]
    : s.state === "outdated" ? ["bad", T.sy.outdated]
    : s.state === "locked" ? ["bad", T.sy.locked]
    : s.state === "keys_lost" ? ["bad", T.sy.keysLost]
    : s.state === "keys_retry" ? ["bad", T.sy.keysRetry]
    : ["busy", s.kind === "folder" ? T.sy.syncing : T.sy.connecting];
  box.className = `tb-sync ${cls}`;
  $("#tsync-text").textContent = text;
  box.title = [s.device, s.server, s.error].filter(Boolean).join(" · ");
}
$("#tsync").onclick = () => openSettings(portable ? "data" : "sync");

// ---------- 导航 ----------

function go(view: View) {
  noteRequest++;
  if (S.view === "notes" && view !== "notes") {
    if (S.editing) finishEdit();
    // 点了「新笔记」又走开、什么都没写的：不留着
    freshNote = null;
  }
  stopRecording();
  closeMenu();
  S.view = view;
  $$(".pg").forEach((v) => (v.hidden = v.dataset.view !== view));
  $$(".pg:not([hidden]) .vb").forEach((s) => (s.scrollTop = 0));
  if (view === "settings") void renderSettings();
  if (view === "reminders") renderReminders();
  if (view === "notes") renderNotes();
  if (view === "otp") void loadOtp();
  renderCounts();
}

hooks.go = go;
hooks.renderAll = renderAll;
hooks.afterSave = () => {
  renderToday();
  void checkNotice();
};
hooks.renderUpdate = renderUpdate;
hooks.say = (msg) => say(msg);

/** 从别的窗口跳过来：打开某条笔记、某条提醒，或者某一页 */
function applyNav(nav: Nav) {
  if (!leaveDrawer()) return;
  const r = nav.reminderId ? S.reminders.find((x) => x.id === nav.reminderId) : null;
  if (r) {
    go("reminders");
    // 先看详情（需求-1.x 第 47.2 节），卡片上点小图、组件上点一条都到这里
    openViewer(r);
  } else if (nav.noteId) void openExternalNote(nav.noteId, nav.find ?? "");
  else {
    // 桌面组件里点「还有 N 条」：笔记本按分类筛好；点「组件设置」：直接到那一页
    if (nav.view === "notes" && nav.sub) return openNoteLocation(nav.sub);
    if (nav.view === "settings") return openSettings(nav.sub, nav.row);
    if (nav.view === "todos") return showUndated();
    go((["today", "reminders", "notes", "otp", "settings", "trash"].includes(nav.view) ? nav.view : "today") as View);
    // 快捷框里粘了一串密钥：到 2FA 页写名字（需求-1.x 第 46 节）
    if (nav.view === "otp" && nav.sub === "add") openOtpAdd(nav.find ?? "");
  }
}

// 键盘：录快捷键、Esc 关掉最上面那层、Ctrl + K 搜索、Ctrl + F 搜笔记、抽屉里 Ctrl + 回车保存
document.addEventListener(
  "keydown",
  async (e) => {
    // 原生模态框处理 Esc、Tab 等按键，不能同时触发背后的搜索或导航。
    if (document.querySelector("dialog.batch[open]")) return;
    if (await recordKey(e)) return;
    const inEditor = !!(e.target as HTMLElement).closest?.(".cm-editor, .tg-wrap");
    if (e.key === "Escape") {
      // 正在打新分类的名字：Esc 只是不加了（输入框自己管）
      if ((e.target as HTMLElement).closest?.(".catin")) return;
      if (!menu.hidden) return closeMenu();
      if (!$("#dlg").hidden) return void ($("#dlg").hidden = true);
      if (!pal.hidden) return closeSearch();
      if (modalOpen()) return M.close?.();
      if (!drawer.hidden) return drawerClose?.();
      return;
    }
    if (e.key === "Enter" && e.ctrlKey && !drawer.hidden && drawer.contains(e.target as Node)) {
      e.preventDefault();
      return drawer.requestSubmit();
    }
    if (e.key === "k" && e.ctrlKey && !e.altKey && !inEditor) {
      e.preventDefault();
      return openSearch();
    }
    if ((e.key === "s" || e.key === "S") && e.ctrlKey && S.editing) {
      e.preventDefault();
      return void saveNote();
    }
    if (e.key === "f" && e.ctrlKey && !e.altKey && !inEditor) {
      e.preventDefault();
      // 在设置里：搜设置
      if (S.view === "settings") return focusSettingsSearch();
      go("notes");
      $<HTMLInputElement>("#nb-search").focus();
    }
  },
  true,
);

// 设置里的弹窗：点外面关掉（恢复码那种必须看完、确认过的不关）
$("#modal").addEventListener("mousedown", (e) => {
  if (e.target === $("#modal") && !$("#modal").querySelector("[data-sticky]")) hideModal();
});

// ---------- 启动 ----------

(async () => {
  let dir: string;
  [S.settings, S.focus, S.sync, dir] = await Promise.all([api.getSettings(), api.getFocus(), api.syncStatus(), api.attachmentDir()]);
  setTags(S.settings.tags);
  setNoteCats(S.settings.note_cats);
  getVersion().then((v) => ($("#brand").title = T.version(v)));
  if (await api.isTestCopy().catch(() => false)) $("#brand").insertAdjacentHTML("beforeend", `<span class="tag" style="--c:var(--danger)">${T.testCopy}</span>`);
  setAttachmentDir(dir);
  setTableGridButton(true);
  setFileSaveButton(true);
  void checkNotice();
  renderTitleSync();
  await load();
  const nav = await api.takeNav();
  if (nav) applyNav(nav);
  // 窗口是藏着建的：第一屏画好了再显示，免得先闪一下白底（见 win.rs）
  requestAnimationFrame(async () => {
    await appWin.show();
    await appWin.setFocus();
    if (!nav) cap.focus();
  });

  listen("data-changed", () => load());
  listen<Checklist>("checklist-changed", (e) => {
    checklist = e.payload;
    renderChecklist();
  });
  api.checklistGet().then((c) => {
    checklist = c;
    renderChecklist();
  }, () => {});
  listen<FocusInfo>("focus-changed", (e) => {
    S.focus = e.payload;
    renderFocus();
    renderToday();
  });
  listen<SyncStatus>("sync-status", (e) => {
    const before = S.sync?.state;
    S.sync = e.payload;
    renderTitleSync();
    renderBanner();
    settingsOnSync(before, e.payload);
  });
  listen<Settings>("settings-changed", (e) => {
    // 在桌面组件上点了「关掉」：设置页上的开关跟着变
    const widgetFlip = S.settings?.widget !== e.payload.widget;
    S.settings = mergeWidgetSnapshot(e.payload, S.settings);
    setTags(e.payload.tags);
    setNoteCats(e.payload.note_cats);
    renderAll();
    settingsOnChange(widgetFlip);
  });
  listen<Nav>("nav", (e) => applyNav(e.payload));
  // 单独的笔记窗口开了、关了：正在这里改同一条的先收起来
  const noteWins = (ids: number[]) => {
    S.noteWins = new Set(ids);
    if (S.view !== "notes") return;
    if (!S.editing || (edNote?.id && S.noteWins.has(edNote.id))) renderNoteDoc();
  };
  listen<number[]>("note-windows", (e) => noteWins(e.payload));
  api.noteWindows().then(noteWins).catch(() => {});
  listen<UpdateStatus>("update-status", (e) => {
    S.update = e.payload;
    renderUpdate();
  });
  api.updateStatus().then((u) => {
    S.update = u;
    renderUpdate();
  });
  api.updateNotice().then((n) => n && say(n));
  // 协议：检查更新时顺便取的；主窗口没开着时来的，下次打开时显示
  listen<TermsView>("terms-changed", (e) => {
    S.terms = e.payload;
    renderBanner();
  });
  api.termsInfo().then((t) => {
    S.terms = t;
    renderBanner();
  }, () => {});
  // 时间在走，每分钟刷新一次"今天"
  setInterval(() => {
    refreshEditor?.();
    renderToday();
    renderCounts();
  }, 60000);
})();

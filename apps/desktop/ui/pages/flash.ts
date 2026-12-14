import "../styles/ui.css";
import "../styles/quickbox.css";
import { mascotOn } from "../lib/look";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  api, errText, newNote, type Device, type FileFound, type FileHit, type LaunchConfig, type LaunchItem, type LaunchStats, type Note, type OtpAdded, type OtpFound, type OtpPreview, type OtpView,
  type Reminder, type Settings,
} from "../lib/api";
import { EMPTY_STATS, emptyRows, iconHtml, kindText, markHit, rank, shortName, visible, whereText, type Hit as AppHit } from "../lib/launch";
import { hasTime as timed, inputProblem, ReminderInputError, noteWhy, parseLocal, type ParsedItem, type ParsedReminder } from "../lib/parse";
import { calc, type Calc } from "../lib/calc";
import { webHit, type WebHit } from "../lib/webkey";
import { spaceOpens } from "../lib/flashspace";
import { createQuickSaver, picKey, undoSaved, type Pic, type Saved } from "../lib/quick";
import { highlight, snippet } from "@shared/md";
import { icon, type IconName } from "@shared/icons";
import { cat, head } from "@shared/mascot";
import { fmtCode, isOtpKey, OTP_SOON_MS, otpHit, otpQuickOrder, otpRing, otpTile } from "@shared/otp";
import { $, ago, copyText, esc, fireAt, friendlyDay, isPaused, isRecurring, isUndated, NO_DATE, noteCatDef, parseDT, repeatLabel, ringsHere, setNoteCats, setTags, tagColor, tagDef, timeOf } from "@shared/util";
import { T } from "../text/quickbox";
import { whenPast, whenShort } from "../text/cards";

// 快捷框（U4）：打程序名打开程序，写一句话记成提醒或笔记，? 开头搜笔记和提醒；打算式出结果，「bd 天气」用网页搜（需求-0.3 第 10 节）。
// 空着时一排 8 个常用（Alt + 数字，或方向键选、回车 / 空格打开）和下一条提醒；打字后结果最多露 6 行，多了往下翻；回车执行选中那一行。
// 点到别处收起时，没写完的那句话留着，下次打开放回去；Esc 关掉的不留。
// 设置里开了「空格启动（实验）」时，打了字以后空格也能打开选中的程序（需求-1.x 第 37 节，规则见 lib/flashspace.ts）

const win = getCurrentWindow();
const stage = $("#stage");
const card = $("#card");
const inp = $<HTMLInputElement>("#inp");
const right = $("#right");
const msg = $("#msg");
const body = $("#body");
const ft = $("#ft");
const savedEl = $("#saved");
let saveQuick = createQuickSaver();
const picsEl = $("#pics");
const menu = $("#menu");
let busy = false;
let useAI = false;
let devices: Device[] = [];
let calcOn = true;
/** 空格启动（实验）：设置里的开关 */
let spaceOn = false;
let webKeys: Settings["web_keys"] = [];

// 能打开的东西：启动时读一次，变了（launcher-changed）再读；用过几次每次打开时读
let items: LaunchItem[] = [];
let cfg: LaunchConfig = { pins: [], aliases: [], custom: [], hidden: [], off: [] };
let stats: LaunchStats = EMPTY_STATS;
/** 提醒：每次打开时读（空着时要显示下一条）；笔记：这次打开后第一次打字时才读 */
let rems: Reminder[] = [];
let notes: Note[] | null = null;
let loadingNotes: Promise<void> | null = null;

/** 常用里最多放几个（和桌面组件里一样） */
const MAX_PINS = 12;
/** 空着时一排放几个（Alt + 1~8） */
const FIRST_ROW = 8;
/** 最近用过的放几排（设置里一到三排） */
let pinRows = 1;
/** 输入框里是带进来的字（按快捷键前选中的、上次没写完的），第一次 Esc 先清空它 */
let picked = false;
/** 点到别处收起时没写完的那句话：下次打开放回去。Esc 关掉、记好了、打开了东西都不留 */
let draft = "";
/** 输入框里的字是哪来的：typed 自己打过字，kept 上次没写完放回来的（这两种收起时留着），picked 选中的文字带进来、还没改过（收起就不要了） */
let src: "" | "typed" | "kept" | "picked" = "";
const MAX_APPS = 6;
const MAX_SEARCH = 20;
/** 记好了那一行停多久 */
const SAVED_MS = 1500;

type Row =
  | { kind: "app"; h: AppHit }
  | { kind: "note"; n: Note }
  | { kind: "rem"; r: Reminder }
  | { kind: "rec" }
  | { kind: "only" }
  /** 照规则存成笔记的（好几行、很长、「笔记」开头、只有链接）：按 Tab 换成待办（需求-1.x 第 47.1 节） */
  | { kind: "astodo" }
  | { kind: "calc"; c: Calc }
  | { kind: "web"; w: WebHit }
  | { kind: "file"; f: FileHit }
  | { kind: "otp"; o: OtpView }
  | { kind: "otpadd"; f: OtpFound };
let rows: Row[] = [];
let sel = 0;
/** 空着时：最近用过的在上、常用的在下（照 ZTools；见 launch.ts emptyRows），两块连起来放在 recents 里，Alt + 数字、data-r 都照它数；pinSel 是方向键选中的那个 */
let recents: LaunchItem[] = [];
/** 每一排从 recents 的第几个开始（方向键上下换排） */
let rowStarts: number[] = [];
let pinSel = -1;
/** 选中的那行是用方向键选的（空格启动用）；打字、鼠标挪过去都不算 */
let arrowPicked = false;
/** 第一行的程序是「像程序名」排上来的（空格启动用） */
let appFirst = false;
/** 这句话说得含糊（先定了时间），底下提示换成「先这样记下」 */
let vague = false;
/** 记好了：框缩成一行，消失前能撤销 */
let saved: { s: Saved; text: string } | null = null;
let savedTimer = 0;
/** 每清空一次加一：撤销到一半窗口关掉了，回来就不再动界面 */
let gen = 0;

const searchText = (v: string) => (/^[?？]/.test(v) ? v.slice(1).trim() : null);
/** 「f 加空格」开头搜文件（需求-1.x 第 21 节）：后面的字；不是搜文件时是 null */
const fileText = (raw: string) => (/^f\s/i.test(raw) ? raw.slice(2).trim() : null);

// ---------- 2FA（需求-1.x 第 46 节）：打 2fa 或账号名列出验证码，回车复制；按 2FA 的快捷键打开的直接列出（otpMode）----------

/** 每次打开时读；有验证码过期了再读一次（otpAt 是读的时候） */
let otps: OtpView[] = [];
let otpAt = 0;
/** 按 2FA 的快捷键打开的：只列 2FA */
let otpMode = false;
/** 2FA 快捷键打开的框里回车后粘回原来的地方（设置里的开关，默认关） */
let otpPaste = false;
/** 粘进来的图片里认出来的 2FA 二维码（按图片的 key） */
const otpScans = new Map<string, OtpFound>();
/** 打的字（otpauth:// 链接、一串密钥）认出来的 */
let otpText: { v: string; f: OtpFound | null } | null = null;
const otpLeft = (o: OtpView) => o.left_ms - (Date.now() - otpAt);
async function loadOtps() {
  const r = await api.listOtps().catch(() => null);
  otps = r?.items ?? [];
  otpAt = Date.now();
}
/** 像不像能认的 2FA：链接，或者一长串字母数字（真认不认交给 Rust） */
const otpLike = (v: string) => /^otpauth(-migration)?:\/\//i.test(v) || (/^[A-Za-z2-7 ]{16,}$/.test(v) && /\d/.test(v));

// ---------- 带着的图片（需求-1.x 第 42.6 节）：粘贴的截图、截图记下来的那张；回车时放进一条笔记 ----------

let pics: { pic: Pic; url: string; key: string }[] = [];
/** 点到别处收起时带着的图（和没写完的字一起），下次打开放回去 */
let draftPics: typeof pics = [];
const MAX_PICS = 4;

function addPic(bytes: Uint8Array, mime: string) {
  const key = picKey(bytes);
  // 同一张图粘了两次（多按了一下 Ctrl + V）：只留一张
  if (pics.some((p) => p.key === key)) return say(T.picSame);
  if (pics.length >= MAX_PICS) return say(T.picFull(MAX_PICS), "err");
  pics.push({ pic: { bytes, mime, name: T.picName }, url: URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mime })), key });
  paintPics();
  render();
  // 是不是 2FA 的二维码（网站开 2FA 时给的、Google 验证器转移账号的）
  void api.otpScan(bytes).then(
    (f) => {
      if (f && pics.some((p) => p.key === key)) {
        otpScans.set(key, f);
        render();
      }
    },
    () => {},
  );
}

function clearPics() {
  pics.forEach((p) => {
    URL.revokeObjectURL(p.url);
    otpScans.delete(p.key);
  });
  pics = [];
  paintPics();
}

function paintPics() {
  picsEl.hidden = !pics.length;
  picsEl.innerHTML = pics.length
    ? pics.map((p, i) => `<span class="qpic"><img src="${p.url}" alt=""><button data-pdel="${i}" tabindex="-1" title="${esc(T.picDel)}" aria-label="${esc(T.picDel)}">${icon("x")}</button></span>`).join("") +
      `<span class="qpicnote">${esc(T.picNote)}</span>`
    : "";
}

// ---------- 搜文件 ----------

/** 最近一次搜文件的结果（q 是搜的字） */
let fileRes: { q: string; found: FileFound } | null = null;
let fileTimer = 0;
let fileGen = 0;

/** 打字停一下再搜；后搜的结果回来了，前面的就不要了 */
function findFiles(q: string) {
  clearTimeout(fileTimer);
  const g = ++fileGen;
  fileTimer = window.setTimeout(async () => {
    const found = await api.fileSearch(q).catch(() => null);
    if (g !== fileGen || !found) return;
    fileRes = { q, found };
    if (fileText(inp.value) === q) render();
  }, 150);
}

const sizeText = (n: number | null) => (n === null ? "" : n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const IMG = /\.(png|jpe?g|gif|webp|bmp|svg|heic)$/i;

/** 结果上面一行：用的是哪种；没有 Everything 时给「一键开启」，装了没开着给「打开 Everything」 */
function fileHead(f: FileFound | undefined): string {
  if (!f || f.engine === "everything" || f.engine === "mine") return "";
  const btn = (act: string, t: string) => `<button class="fbtn" data-fe="${act}" tabindex="-1">${esc(t)}</button>`;
  const what = f.idle ? `${esc(T.fileIdle)} · ${btn("theirs", T.fileIdleGo)}` : `${esc(f.engine === "index" ? T.fileIndex : T.fileOff)} · ${btn("on", T.fileAll)}`;
  return `<div class="fhead">${icon("info")}<span>${what}</span></div>`;
}

async function fileAct(h: FileHit, how: "open" | "dir") {
  try {
    await api.fileAct(h.path, how);
    close();
  } catch (err) {
    say(T.fileFail(errText(err)), "err");
  }
}
const shown = () => visible(items, cfg);
const isRem = (x: ParsedItem): x is ParsedReminder => x.type === "reminder";

function loadNotes() {
  loadingNotes ??= api.listNotes().then(
    (list) => {
      notes = list;
      render();
    },
    () => void (notes = []),
  );
}

// ---------- 画 ----------

const kbd = (k: string) => `<kbd>${esc(k)}</kbd>`;
const ico = (cls: string, name: IconName) => `<span class="ic ${cls}">${icon(name)}</span>`;

/** 一行结果。右边：选中时 ↵，不然 Alt + 第几行（「只记成笔记」写 Tab） */
function line(i: number, ic: string, t: string, s: string, extra = "", cls = "", alt = i < 9 ? T.alt(i + 1) : "") {
  return `<div class="r${cls}" role="option" id="r${i}" data-i="${i}">${ic}<div class="main"><div class="t">${t}</div>${s ? `<div class="s">${s}</div>` : ""}${extra}</div><span class="k"><kbd class="go">↵</kbd>${alt ? `<kbd class="alt">${esc(alt)}</kbd>` : ""}</span></div>`;
}

/** 提醒什么时候：周期的写「每周五 17:00」 */
function remWhen(r: Reminder): string {
  if (r.done) return T.remDone;
  if (isUndated(r)) return T.todoWhen;
  if (isPaused(r)) return "已暂停 · " + repeatLabel(r.repeat, r.due_at);
  if (r.allday) return friendlyDay(fireAt(r));
  if (isRecurring(r.repeat)) return `${repeatLabel(r.repeat, r.due_at)} ${timeOf(fireAt(r))}`;
  const d = parseDT(fireAt(r));
  return d ? (d < new Date() ? whenPast(d) : whenShort(d)) : "";
}

function appSub({ it, why }: AppHit): string {
  const where = it.missing || ["folder", "file", "link"].includes(it.kind) ? whereText(it) : "";
  return [kindText(it), why, where].filter(Boolean).join(" · ");
}

/** 「记下来」那一行：预览把理解出的时间加粗写出来；说得含糊时下面一条黄色小条 */
function recHtml(i: number, v: string, parsed: ParsedItem[]): string {
  const rs = parsed.filter(isRem);
  const r = rs[0];
  if (!r) {
    const why = noteWhy(v);
    return line(i, ico("note", "notebook-pen"), esc(T.rec(v)), esc(T.note) + (why ? ` · ${esc(T.noteWhy[why])}` : ""));
  }
  const problem = inputProblem(parsed);
  if (problem) return line(i, ico("rem", "circle-alert"), esc(T.rec(v)), esc(problem));
  const tag = tagDef(r.tag);
  const place = r.only_on.length ? devices.find((d) => d.uid === r.only_on[0])?.name : "";
  const todo = r.due === NO_DATE;
  const parts = [
    esc(todo ? T.todo : T.reminder),
    `<b>${esc(todo ? T.todoWhen : r.allday ? friendlyDay(r.due) : whenShort(parseDT(r.due) ?? new Date()))}</b>`,
    r.allday && esc(T.dayOnly),
    r.detail && esc(r.detail),
    isRecurring(r.repeat) && esc(repeatLabel(r.repeat, r.due)),
    r.urgent && esc(T.urgent),
    tag && esc(tag.name),
    place && esc(T.onlyOn(place)),
    rs.length > 1 && esc(T.count(rs.length)),
    parsed.some((x) => x.type === "note") && esc(T.alsoNote),
    useAI && esc(T.aiCheck),
  ].filter(Boolean);
  const hint = r.guess ? `<span class="hint">${icon("circle-help")}${esc(r.guess + T.guessTail)}</span>` : "";
  return line(i, ico("rem", todo ? "circle-check" : isRecurring(r.repeat) ? "repeat" : "bell"), esc(T.rec(r.title)), parts.join(" · "), hint, hint ? " tall" : "");
}

/** 一行 2FA：名字、账号、验证码、倒计时圈；最后 5 秒变橙色，写出下一个 */
function otpLine(i: number, o: OtpView, hl: string) {
  const left = otpLeft(o);
  const soon = left <= OTP_SOON_MS;
  const s = Math.max(1, Math.ceil(left / 1000));
  const acct = o.acct ? `<small class="ac">${highlight(esc(o.acct), hl)}</small>` : "";
  return `<div class="r otp" role="option" id="r${i}" data-i="${i}">${otpTile(o.name)}<div class="main"><div class="t">${highlight(esc(o.name), hl)}${acct}</div>
    <div class="s${soon ? " soon" : ""}">${esc(soon ? T.otpSoon(s, fmtCode(o.next)) : T.otpLeft(s))}</div></div><span class="code${soon ? " soon" : ""}">${fmtCode(o.code)}</span>${otpRing(left, o.period)}
    <span class="k"><kbd class="go">↵</kbd>${i < 9 ? `<kbd class="alt">${esc(T.alt(i + 1))}</kbd>` : ""}</span></div>`;
}

/** 「添加 2FA」那一行：一个的带着现在的验证码；转移账号的写几个；只有密钥的要写名字 */
function otpAddLine(i: number, f: OtpFound) {
  if (f.bare) return line(i, ico("otp", "shield-plus"), esc(T.otpAddBare), esc(T.otpAddBareSub));
  const fresh = f.items.filter((x) => !x.exists);
  const one = f.items.length === 1 && !f.skipped.length ? f.items[0] : null;
  if (one && !one.exists) {
    return `<div class="r otp" role="option" id="r${i}" data-i="${i}">${ico("otp", "shield-plus")}<div class="main"><div class="t">${esc(T.otpAdd(one.name, one.acct))}</div><div class="s">${esc(T.otpAddSub)}</div></div>
      <span class="code">${fmtCode(one.code)}</span><span class="k"><kbd class="go">↵</kbd>${i < 9 ? `<kbd class="alt">${esc(T.alt(i + 1))}</kbd>` : ""}</span></div>`;
  }
  if (one) return line(i, ico("otp", "shield-check"), esc(T.otpAdd(one.name, one.acct)), esc(T.otpExists));
  return line(i, ico("otp", "download"), esc(fresh.length ? T.otpAddMany(fresh.length) : T.otpAllExist(f.items.length)), esc(T.otpAddManySub(f.skipped)));
}

function rowHtml(row: Row, i: number, v: string, parsed: ParsedItem[]): string {
  const q = searchText(v);
  const hl = q ?? v;
  if (row.kind === "otp") return otpLine(i, row.o, hl);
  if (row.kind === "otpadd") return otpAddLine(i, row.f);
  if (row.kind === "app") return line(i, iconHtml(row.h.it, "ic"), markHit(row.h.it, hl), esc(appSub(row.h)), "", row.h.it.missing ? " gone" : "");
  if (row.kind === "note") {
    const n = row.n;
    const c = noteCatDef(n.tag);
    const tag = c ? `<span class="tagmini" style="${tagColor(c.color)}">${esc(c.name)}</span>` : "";
    const sub = q !== null ? snippet(n.body, q) : esc(ago(n.updated_at));
    return line(i, ico("note", "file-text"), highlight(esc(n.title || T.blankNote), hl) + tag, `${esc(T.note)}${sub ? ` · ${sub}` : ""}`);
  }
  if (row.kind === "rem") {
    const r = row.r;
    return line(i, ico("rem", isUndated(r) ? "circle-check" : isRecurring(r.repeat) ? "repeat" : "bell"), highlight(esc(r.title), hl), esc(`${isUndated(r) ? T.todo : T.reminder} · ${remWhen(r)}`), "", r.done ? " gone" : "");
  }
  if (row.kind === "only" && pics.length && !v) return line(i, ico("note", "notebook-pen"), esc(T.picOnly), esc(T.picOnlySub));
  if (row.kind === "only") return line(i, ico("note", "notebook-pen"), esc(T.noteOnly), esc(T.noteOnlySub), "", "", "Tab");
  if (row.kind === "astodo") return line(i, ico("rem", "circle-check"), esc(T.asTodo), esc(T.asTodoSub), "", "", "Tab");
  if (row.kind === "calc") return line(i, ico("calc", "calculator"), esc(row.c.value === null ? T.calcBad : `= ${row.c.shown}`), esc(row.c.expr), "", " big");
  if (row.kind === "web") return line(i, ico("web", "search"), esc(T.webSearch(row.w.k.name, row.w.q)), esc(T.webSub(row.w.q)));
  if (row.kind === "file") {
    const h = row.f;
    const sub = [h.dir, h.folder ? T.fileFolder : sizeText(h.size), h.modified ?? ""].filter(Boolean).join(" · ");
    const words = (fileText(v) ?? "").split(/\s+/).filter((w) => w && !/[*:?]/.test(w));
    const name = words.reduce((html, w) => highlight(html, w), esc(h.name));
    return line(i, ico("file", h.folder ? "folder" : IMG.test(h.name) ? "image" : "file-text"), name, esc(sub));
  }
  return recHtml(i, v, parsed);
}

/** 笔记和提醒里找：? 开头时正文也找；平时只看标题，免得太多 */
function findNotes(q: string, deep: boolean, max: number): Row[] {
  if (!q) return [];
  const ql = q.toLowerCase();
  const has = (...s: string[]) => s.some((x) => x.toLowerCase().includes(ql));
  const rs = rems.filter((r) => (deep ? has(r.title, r.detail) : has(r.title)));
  // 没做完的提醒排在前面，再是笔记，做完的提醒最后
  return [
    ...rs.filter((r) => !r.done).map((r): Row => ({ kind: "rem", r })),
    ...(notes ?? []).filter((n) => (deep ? has(n.title, n.body) : has(n.title))).map((n): Row => ({ kind: "note", n })),
    ...(deep ? rs.filter((r) => r.done).map((r): Row => ({ kind: "rem", r })) : []),
  ].slice(0, max);
}

function render() {
  if (busy || saved) return;
  closeMenu();
  const v = inp.value.trim();
  const q = searchText(v);
  const fq = q === null ? fileText(inp.value) : null;
  // 「关键字 + 空格」：带着空格看，只打关键字时不算
  const web = q === null && fq === null ? webHit(inp.value, webKeys) : null;
  const mode = otpMode
    ? `<span class="mode">${icon("shield-check")}${esc(T.otp)}</span>`
    : q !== null
      ? `<span class="mode">${icon("search")}${esc(T.search)}</span>`
      : fq !== null
        ? `<span class="mode">${icon("folder")}${esc(T.files)}</span>`
        : web
          ? `<span class="mode">${icon("globe")}${esc(web.k.name)}</span>`
          : "";
  right.innerHTML = `${mode}<button class="qset" id="qset" tabindex="-1" title="${esc(T.settings)}" aria-label="${esc(T.settings)}">${icon("settings")}</button>`;
  appFirst = false;
  // 按 2FA 的快捷键打开的：只列 2FA，打字筛
  if (otpMode) return renderOtps(v);
  // 粘的截图里认出了 2FA 的二维码：第一行「添加 2FA」
  const scanned = pics.map((p) => otpScans.get(p.key)).find((f) => !!f);
  const picNote = picsEl.querySelector(".qpicnote");
  if (picNote) picNote.textContent = scanned ? T.otpPicNote : T.picNote;
  // 只有图片、还没写字：回车就存成一条带图的笔记
  if (!v && pics.length) {
    rows = scanned ? [{ kind: "otpadd", f: scanned }, { kind: "only" }] : [{ kind: "only" }];
    sel = 0;
    body.innerHTML = `<div class="sep"></div>${listHtml("", [])}`;
    return paint();
  }
  if (!v) return renderEmpty();
  // 打 2fa、otp、验证码：列出全部 2FA
  if (isOtpKey(v)) return renderOtps("");
  // 打（粘）的是 otpauth:// 链接、一串密钥：交给 Rust 认，认出来第一行「添加 2FA」
  if (otpLike(v) && otpText?.v !== v) {
    otpText = { v, f: null };
    void api.otpRecognize(v).then(
      (f) => {
        otpText = { v, f };
        if (f && inp.value.trim() === v) render();
      },
      () => {},
    );
  }
  const typedOtp = otpText?.v === v ? otpText.f : null;
  if (!notes) loadNotes();
  pinSel = -1;
  let html: string;
  if (q !== null) {
    rows = findNotes(q, true, MAX_SEARCH);
    html = rows.length
      ? listHtml(v, [])
      : !notes
        ? `<div class="qempty plain">${esc(T.searching)}</div>`
        : !q
          ? `<div class="qempty plain">${esc(T.searchHint)}</div>`
          : `<div class="qempty"><span class="cat">${cat("normal")}</span>${esc(T.notFound(mascotOn()))}</div>`;
  } else if (fq !== null) {
    vague = false;
    if (fq && fileRes?.q !== fq) findFiles(fq);
    const f = fileRes?.found;
    // 新的结果回来之前先留着上一次的，不闪
    rows = fq && f ? f.hits.map((h): Row => ({ kind: "file", f: h })) : [];
    html =
      fileHead(f) +
      (rows.length
        ? listHtml(v, [])
        : !fq
          ? `<div class="qempty plain">${esc(T.fileHint)}</div>`
          : fileRes?.q !== fq
            ? `<div class="qempty plain">${esc(T.searching)}</div>`
            : `<div class="qempty"><span class="cat">${cat("normal")}</span>${esc(T.fileNone)}</div>`);
  } else if (web) {
    // 网页关键字：只有这一行和「记下来」（万一真想记这句话）
    vague = false;
    rows = [{ kind: "web", w: web }, { kind: "rec" }];
    html = listHtml(v, parseLocal(v, new Date(), devices));
  } else {
    const parsed = parseLocal(v, new Date(), devices);
    // 写了时间的才算（没写时间的一句话现在也是待办，拿它认「像一句话」的话，打程序名也会当成要记下来）
    const hasTime = parsed.some(timed) || !!inputProblem(parsed);
    vague = !!parsed.find(isRem)?.guess;
    const apps = rank(v, shown(), cfg, stats, MAX_APPS).map((h): Row => ({ kind: "app", h }));
    const found = v.length >= 2 ? findNotes(v, false, 3) : [];
    const strong = apps[0]?.kind === "app" && apps[0].h.score >= 80;
    const sentence = hasTime || v.length >= 12 || (/\s/.test(v) && !strong);
    const rec: Row = { kind: "rec" };
    // 按 Tab 换另一种（需求-1.x 第 47.1 节）：记成待办的换「只记成笔记」，照规则存成笔记的换「记成待办」
    const only: Row[] = parsed.some(isRem) ? (sentence ? [{ kind: "only" }] : []) : noteWhy(v) ? [{ kind: "astodo" }] : [];
    // 像程序名：程序在前；短短几个字、对上了笔记标题：笔记在前；像一句话：记下来在前，「只记成笔记」排第二
    rows =
      strong && !sentence
        ? [...apps, ...found, rec, ...only]
        : !sentence && found.length
          ? [...found, ...apps, rec, ...only]
          : [rec, ...only, ...found, ...apps.slice(0, 2)];
    // 算式：结果排第一行。认出了时间的（2026-03-05、3/5）是日期，不当算式
    const c = calcOn && !hasTime ? calc(v) : null;
    if (c) rows = [{ kind: "calc", c }, ...rows.filter((r) => r.kind !== "only" && r.kind !== "astodo")];
    // 2FA：账号名对上的放最前（像一句话时不放）；认出来是 2FA 链接、密钥、二维码的，「添加 2FA」在最前
    const otpRows = !sentence && v.length >= 2 ? otpQuickOrder(otps.filter((o) => otpHit(o, v))).slice(0, 3).map((o): Row => ({ kind: "otp", o })) : [];
    const add = typedOtp ?? scanned;
    rows = [...(add ? [{ kind: "otpadd", f: add } as Row] : []), ...otpRows, ...rows];
    appFirst = strong && !sentence && rows[0]?.kind === "app";
    html = listHtml(v, parsed);
  }
  sel = Math.min(sel, Math.max(0, rows.length - 1));
  body.innerHTML = `<div class="sep"></div>${html}`;
  paint();
}

/** 只列 2FA：按 2FA 的快捷键打开的，或者打了 2fa、otp、验证码 */
function renderOtps(q: string) {
  pinSel = -1;
  rows = otpQuickOrder(otps)
    .filter((o) => !q || otpHit(o, q))
    .map((o): Row => ({ kind: "otp", o }));
  sel = Math.min(sel, Math.max(0, rows.length - 1));
  const none = `<div class="qempty plain">${esc(otps.length ? T.otpNoHit(q) : T.otpNone)}</div>`;
  body.innerHTML = `<div class="sep"></div>${rows.length ? listHtml(q, []) : none}`;
  paint();
}

const listHtml = (v: string, parsed: ParsedItem[]) =>
  `<div class="res" id="res" role="listbox">${rows.map((r, i) => rowHtml(r, i, v, parsed)).join("")}</div>`;

/** 下一条提醒：今天的；今天没有了就是明天的第一条；只在别的电脑上提醒的不算 */
function nextRem(): { r: Reminder; d: Date } | null {
  const now = new Date();
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2);
  const me = devices.find((d) => d.me)?.uid;
  let best: { r: Reminder; d: Date } | null = null;
  for (const r of rems) {
    // 只有日期的、待办不弹，不算
    if (r.done || r.deleted_at || r.allday || isPaused(r) || isUndated(r) || !ringsHere(r, me)) continue;
    const d = parseDT(fireAt(r));
    if (d && d >= now && d < end && (!best || d < best.d)) best = { r, d };
  }
  return best;
}

function nextHtml(): string {
  const nx = nextRem();
  if (!nx) return "";
  const now = new Date();
  const today = nx.d.getDate() === now.getDate();
  const min = Math.round((nx.d.getTime() - now.getTime()) / 60000);
  const left = !today ? "" : min < 1 ? T.soon : min < 60 ? T.inMin(min) : T.inHour(Math.floor(min / 60), min % 60);
  const when = today ? whenPast(nx.d) : whenShort(nx.d);
  return `<button class="next" id="next" tabindex="-1">${icon("bell")}${esc(T.next)}<b>${esc(`${when} ${nx.r.title}`)}</b>${left ? `<span class="in">${esc(left)}</span>` : ""}</button>`;
}

function renderEmpty() {
  rows = [];
  const { pins: fixed, recent } = emptyRows(shown(), cfg, stats, FIRST_ROW * Math.min(Math.max(pinRows, 1), 3));
  recents = [...recent, ...fixed];
  const starts = (from: number, n: number) => Array.from({ length: Math.ceil(n / FIRST_ROW) }, (_, k) => from + k * FIRST_ROW);
  rowStarts = [...starts(0, recent.length), ...starts(recent.length, fixed.length)];
  pinSel = Math.min(pinSel, recents.length - 1);
  const grid = (list: LaunchItem[], from: number) =>
    `<div class="pins" role="listbox">${list
      .map((it, i) => `<button class="pin" data-r="${from + i}" title="${esc(it.name)}" tabindex="-1">${iconHtml(it, "ic")}<span class="nm">${esc(shortName(it.name))}</span></button>`)
      .join("")}</div>`;
  const lab = (t: string) => `<div class="plab">${esc(t)}</div>`;
  // 两块都有才写小字；一个都没放进常用的，和以前一样只有一块
  const pins = !recents.length
    ? ""
    : fixed.length && recent.length
      ? lab(T.recentLab) + grid(recent, 0) + lab(T.pinsLab) + grid(fixed, recent.length)
      : grid(recents, 0);
  const next = nextHtml();
  body.innerHTML = pins || next ? `<div class="sep"></div>${pins}${next}` : "";
  paintPins();
}

function paint() {
  for (const el of body.querySelectorAll<HTMLElement>(".r")) el.setAttribute("aria-selected", String(Number(el.dataset.i) === sel));
  body.querySelector(`.r[data-i="${sel}"]`)?.scrollIntoView({ block: "nearest" });
  if (rows.length) inp.setAttribute("aria-activedescendant", `r${sel}`);
  else inp.removeAttribute("aria-activedescendant");
  footer();
}

function paintPins() {
  for (const el of body.querySelectorAll<HTMLElement>(".pin")) el.setAttribute("aria-selected", String(Number(el.dataset.r) === pinSel));
  footer();
}

/** 现在按空格算不算打开选中的程序（空格启动，lib/flashspace.ts） */
function spaceNow(composing = false): boolean {
  return spaceOpens({
    on: spaceOn,
    composing,
    value: inp.value,
    app: rows[sel]?.kind === "app",
    picked: arrowPicked,
    top: appFirst && sel === 0,
    webKey: !!webHit(`${inp.value} `, webKeys),
  });
}

/** 底下一行：只列这一刻有用的几个按键 */
function footer() {
  const k = (keys: string[], t: string) => `<span>${keys.map(kbd).join("")}${esc(t)}</span>`;
  const K = T.key;
  const v = inp.value.trim();
  const row = rows[sel];
  const move = rows.length > 1 ? k(["↑", "↓"], K.pick) : "";
  if (row?.kind === "otp") {
    ft.innerHTML = k(["↵"], otpMode && otpPaste ? K.otpPaste : K.otpCopy) + move + k(["Esc"], K.close);
  } else if (row?.kind === "otpadd") {
    ft.innerHTML = k(["↵"], K.otpAdd) + move + k(["Esc"], K.close);
  } else if (otpMode) {
    ft.innerHTML = k(["Esc"], K.close);
  } else if (!v && pinSel >= 0) {
    ft.innerHTML = k(["↵", K.space], K.open) + k(rowStarts.length > 1 ? ["←", "→", "↑", "↓"] : ["←", "→"], K.pick) + k(["Esc"], K.close);
  } else if (!v) {
    ft.innerHTML = (recents.length ? k(["Alt", `1–${Math.min(recents.length, 9)}`], K.pins) + k(["←", "→"], K.pick) : "") + k(["?"], K.searchPrefix) + k(["f", K.space], K.filePrefix) + k(["Esc"], K.close);
  } else if (searchText(v) !== null) {
    ft.innerHTML = (rows.length ? k(["↵"], K.openMain) + move : "") + k(["Esc"], K.close);
  } else if (row?.kind === "file") {
    const by = fileRes?.found.engine === "everything" || fileRes?.found.engine === "mine" ? `<span>${esc(T.fileEverything)}</span>` : "";
    ft.innerHTML = k(["↵"], K.open) + k(["Shift", "↵"], K.dir) + k(["Ctrl", "C"], K.copyPath) + k([K.rightClick], K.more) + by;
  } else if (row?.kind === "app") {
    const it = row.h.it;
    // 开着空格启动、这会儿按空格能打开：回车旁边多一个「空格」（橘色）
    const open = spaceNow() ? `<span>${kbd("↵")}<kbd class="new">${esc(K.space)}</kbd>${esc(K.open)}</span>` : k(["↵"], K.open);
    ft.innerHTML = open + (canAdmin(it) ? k(["Ctrl", "↵"], K.admin) : "") + (canDir(it) ? k(["Shift", "↵"], K.dir) : "") + k([K.rightClick], K.more);
  } else if (row?.kind === "rec") {
    const alt = rows.find((r) => r.kind === "only" || r.kind === "astodo");
    ft.innerHTML = vague
      ? k(["↵"], K.saveVague) + `<span>${esc(K.vagueTip)}</span>`
      : k(["↵"], K.save) + (alt ? k(["Tab"], alt.kind === "astodo" ? K.asTodo : K.noteOnly) : "") + move;
  } else if (row?.kind === "only" || row?.kind === "astodo") {
    ft.innerHTML = k(["↵"], row.kind === "astodo" ? K.asTodo : K.noteOnly) + k(["Tab"], K.save) + move;
  } else if (row?.kind === "calc") {
    ft.innerHTML = (row.c.value !== null ? k(["↵"], K.copy) : "") + move + k(["Esc"], K.close);
  } else if (row?.kind === "web") {
    ft.innerHTML = k(["↵"], row.w.q ? K.webGo : K.webHome) + `<span>${esc(K.webWhere)}</span>`;
  } else ft.innerHTML = k(["↵"], K.openMain) + move + k(["Esc"], K.close);
}

function say(text: string, kind: "ok" | "err" = "ok") {
  msg.hidden = !text;
  msg.innerHTML = text ? `<div class="banner ${kind}">${icon(kind === "ok" ? "circle-check" : "circle-alert")}<div>${esc(text)}</div></div>` : "";
}

/** 重新播一次进场动画 */
function replay(el: HTMLElement) {
  el.classList.remove("enter");
  void el.offsetWidth;
  el.classList.add("enter");
}

// ---------- 做 ----------

const canAdmin = (it: LaunchItem) => !["store", "link", "folder"].includes(it.kind) && (it.kind === "desk" || !!it.path);
const canDir = (it: LaunchItem) => !["store", "link"].includes(it.kind);

async function launch(it: LaunchItem, how: "open" | "admin" | "dir" = "open") {
  try {
    await api.launcherOpen(it.id, how, inp.value.trim() || undefined);
    close();
  } catch (err) {
    say(T.launchFail(it.name, errText(err)), "err");
  }
}

async function openHit(row: Row) {
  // 带上搜的字：主窗口里标出来、滚到那一段
  if (row.kind === "note") await api.openMainNav("notes", row.n.id, undefined, undefined, undefined, searchText(inp.value) ?? inp.value.trim());
  else if (row.kind === "rem") await api.openMainNav("reminders", undefined, row.r.id);
  close();
}

/** 回车复制算出来的结果（不带千分位），框缩成一行「已复制 448」 */
async function copyCalc(c: Calc) {
  if (c.value === null) return;
  try {
    await copyText(c.value);
  } catch (err) {
    return say(errText(err), "err");
  }
  showDone(T.copied(c.value), c.expr);
}

async function openWeb(w: WebHit) {
  try {
    await api.openUrl(w.url);
    close();
  } catch (err) {
    say(T.webFail(errText(err)), "err");
  }
}

/** 记下来；asNote 时只记成笔记，"todo" 时整句记成待办 */
async function save(asNote: boolean | "todo" = false) {
  const typed = inp.value.trim();
  if ((!typed && !pics.length) || busy) return;
  // 只有截图没写字：存成一条笔记，标题「截图」
  const v = typed || T.picName;
  if (!typed) asNote = true;
  busy = true;
  inp.disabled = true;
  closeMenu();
  say("");
  body.innerHTML = `<div class="sep"></div><div class="qempty plain"><span class="spin"></span>${esc(useAI && !asNote ? T.thinking : T.saving)}</div>`;
  ft.innerHTML = "";
  try {
    const s = await saveQuick(v, useAI && !!typed, devices, asNote, pics.map((p) => p.pic));
    busy = false;
    showSaved(s, v);
  } catch (err) {
    busy = false;
    inp.disabled = false;
    render();
    say(err instanceof ReminderInputError ? err.message : T.saveFail(errText(err)), "err");
    inp.focus();
  }
}

/** 记好了：框缩成一行，团子猫蹦一下（关掉团子猫时是绿色的勾），过一会儿自己消失；鼠标停在上面时不消失 */
function showSaved(s: Saved, text: string) {
  saved = { s, text };
  const on = mascotOn();
  const r = s.items.find(isRem);
  const title = !r ? T.savedNote(on) : r.due === NO_DATE ? T.savedTodo(on) : r.allday ? T.savedDay(on, friendlyDay(r.due, false)) : T.savedRem(on, whenShort(parseDT(r.due) ?? new Date()));
  const sub = r
    ? [r.title, r.detail, s.reminders.length > 1 && T.count(s.reminders.length), r.guess && T.savedGuess, s.notes.length > 0 && T.savedAlsoNote]
    : [s.notes[0]?.title || text];
  if (s.aiFailed) sub.push(T.aiFailed);
  savedEl.innerHTML = `<span class="cat mascot play">${cat("happy")}</span><span class="nocat">${icon("check")}</span><div class="m"><b>${esc(title)}</b><span>${esc(sub.filter(Boolean).join(" · "))}</span></div><button class="undo" id="undo">${esc(T.undo)}</button>`;
  card.hidden = true;
  savedEl.hidden = false;
  replay(savedEl);
  armSaved(s.aiFailed ? SAVED_MS * 2 : SAVED_MS);
}

/** 做好了一件不用撤销的事（复制了结果）：框缩成一行，过一会儿自己消失 */
function showDone(title: string, sub: string) {
  savedEl.innerHTML = `<span class="cat mascot play">${cat("happy")}</span><span class="nocat">${icon("check")}</span><div class="m"><b>${esc(title)}</b><span>${esc(sub)}</span></div>`;
  card.hidden = true;
  savedEl.hidden = false;
  replay(savedEl);
  armSaved(SAVED_MS);
}

function armSaved(ms: number) {
  clearTimeout(savedTimer);
  savedTimer = window.setTimeout(() => close(), ms);
}

/** 撤销：刚记的删掉（不进回收站），回到输入框，这句话还在 */
async function undo() {
  if (!saved) return;
  const { s, text } = saved;
  const g = gen;
  clearTimeout(savedTimer);
  $<HTMLButtonElement>("#undo").disabled = true;
  try {
    await undoSaved(s);
  } catch (err) {
    if (g !== gen) return;
    $("#saved .m span").textContent = T.undoFail(errText(err));
    return armSaved(SAVED_MS * 3);
  }
  if (g !== gen) return;
  saved = null;
  savedEl.hidden = true;
  card.hidden = false;
  inp.disabled = false;
  inp.value = text;
  render();
  say(T.undone);
  inp.focus();
}

function run(i: number, how: "open" | "admin" | "dir" = "open") {
  const row = rows[i];
  if (!row || busy) return;
  if (row.kind === "app") return launch(row.h.it, how);
  if (row.kind === "rec") return save();
  if (row.kind === "only") return save(true);
  if (row.kind === "astodo") return save("todo");
  if (row.kind === "calc") return copyCalc(row.c);
  if (row.kind === "web") return openWeb(row.w);
  if (row.kind === "file") return fileAct(row.f, how === "dir" ? "dir" : "open");
  if (row.kind === "otp") return copyOtp(row.o);
  if (row.kind === "otpadd") return addOtp(row.f);
  return openHit(row);
}

/** 回车复制验证码：框缩成一行「复制了 GitHub 的验证码」。2FA 快捷键打开的、设置里开了粘回去：收起，替你按 Ctrl + V */
async function copyOtp(o: OtpView) {
  const paste = otpMode && otpPaste;
  try {
    await api.copyOtp(o.id, paste);
  } catch (err) {
    return say(T.otpFail(errText(err)), "err");
  }
  if (paste) return close();
  showDone(T.otpCopied(o.name), T.otpCopiedSub);
}

/** 加认出来的 2FA。只有一串密钥的，到主窗口 2FA 页里写名字 */
async function addOtp(f: OtpFound) {
  if (f.bare) {
    await api.openMainNav("otp", undefined, undefined, "add", undefined, f.items[0]?.secret ?? "");
    return close();
  }
  const fresh = f.items.filter((x) => !x.exists);
  if (!fresh.length) return say(T.otpAllExist(f.items.length));
  let r: OtpAdded;
  try {
    r = await api.addOtps(fresh);
  } catch (err) {
    return say(T.otpFail(errText(err)), "err");
  }
  // 二维码截图不用再存成笔记
  clearPics();
  otpText = null;
  inp.value = "";
  await loadOtps();
  showOtpAdded(fresh, r);
}

/** 加好了：带着现在的验证码（网站要确认时用），问一句恢复码记了没有。不自己消失，点别处、Esc 收起 */
function showOtpAdded(items: OtpPreview[], r: OtpAdded) {
  const one = items.length === 1 ? items[0] : null;
  const id = one ? r.ids[0] : undefined;
  const title = one ? T.otpAdded(one.name) : T.otpAddedMany(r.ids.length, r.skipped);
  // 认的时候算的验证码可能已经换了，用刚加好的那个现在的
  const code = otps.find((o) => o.id === id)?.code ?? one?.code ?? "";
  savedEl.innerHTML = `<span class="cat mascot play">${cat("happy")}</span><span class="nocat">${icon("check")}</span><div class="m"><b>${esc(title)}</b>
    ${one && code ? `<p>${esc(T.otpConfirm(fmtCode(code)))}</p>` : ""}<p>${esc(T.otpRecovery)}</p>
    <div class="acts">${id ? `<button class="btn sm" data-ocopy="${id}">${icon("copy")}${esc(T.otpCopyCode)}</button>` : ""}<button class="btn sm pri" data-onote="${esc(one?.name ?? T.otp)}">${icon("notebook-pen")}${esc(T.otpToNote)}</button><button class="btn sm ghost" data-oclose>${esc(T.otpLater)}</button></div></div>`;
  card.hidden = true;
  savedEl.hidden = false;
  replay(savedEl);
}

savedEl.addEventListener("click", async (e) => {
  const el = e.target as HTMLElement;
  const c = el.closest<HTMLButtonElement>("[data-ocopy]");
  if (c) {
    try {
      await api.copyOtp(Number(c.dataset.ocopy));
      c.disabled = true;
      c.innerHTML = `${icon("check")}${esc(T.otpCopiedShort)}`;
    } catch (err) {
      c.textContent = T.otpFail(errText(err));
    }
    return;
  }
  const n = el.closest<HTMLElement>("[data-onote]");
  if (n) {
    try {
      const note = await api.saveNote(newNote({ title: T.otpNoteTitle(n.dataset.onote ?? "") }));
      await api.openNoteWindow(note.id);
    } catch {
      /* 记不上就算了，主窗口里能自己记 */
    }
    return close();
  }
  if (el.closest("[data-oclose]")) close();
});

// ---------- 右键菜单：放到常用里（这里空着时那一排和桌面组件上都有）、起别名、不显示 ----------

let menuFor: LaunchItem | null = null;
/** 右键的是搜到的文件 */
let menuFile: FileHit | null = null;

function openFileMenu(h: FileHit, x: number, y: number) {
  menuFor = null;
  menuFile = h;
  const M = T.menu;
  const mi = (m: string, ic: IconName, t: string, tail = "") => `<button class="mi" data-m="${m}" role="menuitem">${icon(ic)}${esc(t)}${tail}</button>`;
  menu.innerHTML =
    mi("fopen", "external-link", M.open, kbd("↵")) +
    mi("fdir", "folder-open", M.dir, kbd("Shift ↵")) +
    mi("fcopy", "copy", T.key.copyPath, kbd("Ctrl C")) +
    `<div class="msep"></div>` +
    mi("fpin", "pin", M.pin) +
    (h.folder ? "" : mi("fnote", "notebook-pen", M.toNote));
  menu.hidden = false;
  menu.style.left = `${Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 24))}px`;
  menu.style.top = `${y}px`;
  fit();
}

async function copyPath(h: FileHit) {
  try {
    await copyText(h.path);
    say(T.fileCopied(h.name));
  } catch (err) {
    say(errText(err), "err");
  }
}

async function fileMenuAction(m: string, h: FileHit) {
  closeMenu();
  if (m === "fopen" || m === "fdir") return fileAct(h, m === "fdir" ? "dir" : "open");
  if (m === "fcopy") return copyPath(h);
  try {
    if (m === "fpin") {
      // 加到「自己加的」，再放进常用（和设置里加的一样，id 是 path:路径）
      const id = `path:${h.path}`;
      if (!cfg.pins.includes(id) && cfg.pins.length >= MAX_PINS) return say(T.pinsFull(MAX_PINS), "err");
      await api.fileAct(h.path, "grant");
      const custom = cfg.custom.some((c) => c.target === h.path) ? cfg.custom : [...cfg.custom, { name: h.name, target: h.path }];
      return saveCfg({ ...cfg, custom, pins: cfg.pins.includes(id) ? cfg.pins : [...cfg.pins, id] }, T.filePinned(h.name));
    }
    if (m === "fnote") {
      const id = await api.fileToNote(h.path);
      await api.openMainNav("notes", id);
      return close();
    }
  } catch (err) {
    say(T.fileFail(errText(err)), "err");
  }
}

function closeMenu() {
  if (menu.hidden) return;
  menu.hidden = true;
  menuFor = null;
  menuFile = null;
  fit();
}

function openMenu(it: LaunchItem, x: number, y: number) {
  menuFor = it;
  menuFile = null;
  const M = T.menu;
  const al = cfg.aliases.filter((a) => a.id === it.id).map((a) => a.alias);
  const mi = (m: string, ic: IconName, t: string, tail = "", cls = "") => `<button class="mi${cls}" data-m="${m}" role="menuitem">${icon(ic)}${esc(t)}${tail}</button>`;
  menu.innerHTML =
    mi("open", "external-link", M.open, kbd("↵")) +
    (canAdmin(it) ? mi("admin", "shield", M.admin, kbd("Ctrl ↵")) : "") +
    (canDir(it) ? mi("dir", "folder-open", M.dir, kbd("Shift ↵")) : "") +
    `<div class="msep"></div>` +
    mi("pin", "pin", cfg.pins.includes(it.id) ? M.unpin : M.pin) +
    mi("alias", "pencil", M.alias, al.length ? `<small>${esc(al.join("、"))}</small>` : "") +
    mi("hide", "eye-off", M.hide, "", " danger");
  menu.hidden = false;
  menu.style.left = `${Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 24))}px`;
  menu.style.top = `${y}px`;
  fit();
}

async function saveCfg(next: LaunchConfig, done: string) {
  try {
    await api.launcherSave(next);
    cfg = next;
    render();
    say(done);
  } catch (err) {
    say(T.cfgFail(errText(err)), "err");
  }
}

async function menuAction(m: string) {
  if (menuFile) return fileMenuAction(m, menuFile);
  const it = menuFor;
  if (!it) return;
  if (m === "alias") return aliasForm(it);
  closeMenu();
  if (m === "open" || m === "admin" || m === "dir") return launch(it, m);
  if (m === "pin") {
    const on = cfg.pins.includes(it.id);
    if (!on && cfg.pins.length >= MAX_PINS) return say(T.pinsFull(MAX_PINS), "err");
    const pins = on ? cfg.pins.filter((p) => p !== it.id) : [...cfg.pins, it.id];
    return saveCfg({ ...cfg, pins }, on ? T.unpinned(it.name) : T.pinned(it.name));
  }
  if (m === "hide") return saveCfg({ ...cfg, hidden: [...cfg.hidden, it.id] }, T.hidden(it.name));
}

function aliasForm(it: LaunchItem) {
  menu.innerHTML = `<form class="alias" id="alias-form"><label for="alias-in">${esc(T.aliasLabel)}</label><input class="field" id="alias-in" placeholder="${esc(T.aliasEg(/[㐀-鿿]/.test(it.name) ? "wx" : "ps"))}" maxlength="20" autocomplete="off" spellcheck="false"><button class="btn pri sm">${esc(T.aliasOk)}</button></form>`;
  fit();
  const ai = $<HTMLInputElement>("#alias-in");
  ai.focus();
  $("#alias-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const alias = ai.value.trim().toLowerCase();
    closeMenu();
    inp.focus();
    if (!alias) return;
    const aliases = [...cfg.aliases.filter((a) => a.alias !== alias), { alias, id: it.id }];
    saveCfg({ ...cfg, aliases }, T.aliased(alias, it.name));
  });
}

menu.addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-m]");
  if (b) menuAction(b.dataset.m!);
});
menu.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.stopPropagation();
    closeMenu();
    inp.focus();
  }
});

// ---------- 鼠标、键盘 ----------

body.addEventListener("mousemove", (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>(".r");
  if (!el || Number(el.dataset.i) === sel) return;
  sel = Number(el.dataset.i);
  arrowPicked = false;
  paint();
});
body.addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  const p = t.closest<HTMLElement>("[data-r]");
  if (p) return void launch(recents[Number(p.dataset.r)]);
  // 搜文件上面那一行：一键开启（到设置里说清楚再开）、打开用户自己装的 Everything
  const fe = t.closest<HTMLElement>("[data-fe]")?.dataset.fe;
  if (fe === "on") return void api.openMainNav("settings", undefined, undefined, "quick", "file_search").then(() => close(), () => close());
  if (fe === "theirs") {
    api.everythingOpenTheirs().then(
      () => {
        fileRes = null;
        setTimeout(render, 1500);
      },
      (err) => say(T.fileFail(errText(err)), "err"),
    );
    return;
  }
  if (t.closest("#next")) {
    const nx = nextRem();
    if (nx) api.openMainNav("reminders", undefined, nx.r.id).then(() => close(), () => close());
    return;
  }
  const el = t.closest<HTMLElement>(".r");
  if (el) run(Number(el.dataset.i));
});
body.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  const t = e.target as HTMLElement;
  const p = t.closest<HTMLElement>("[data-r]");
  const el = t.closest<HTMLElement>(".r");
  const row = el ? rows[Number(el.dataset.i)] : null;
  const it = p ? recents[Number(p.dataset.r)] : row?.kind === "app" ? row.h.it : null;
  if (it) openMenu(it, e.clientX, e.clientY);
  else if (row?.kind === "file") openFileMenu(row.f, e.clientX, e.clientY);
});
// 输入框里留着系统的右键菜单（粘贴），别处不要
document.addEventListener("contextmenu", (e) => {
  if (!(e.target as HTMLElement).closest("input")) e.preventDefault();
});
// 点框里别处时焦点留在输入框里，接着打字
card.addEventListener("mousedown", (e) => {
  if (!(e.target as HTMLElement).closest("input")) e.preventDefault();
});
document.addEventListener("mousedown", (e) => {
  if (!menu.hidden && !(e.target as HTMLElement).closest("#menu")) closeMenu();
});

// 右边的齿轮：到设置的「快捷框」那一页
right.addEventListener("click", (e) => {
  if (!(e.target as HTMLElement).closest("#qset")) return;
  const done = () => close(true);
  api.openMainNav("settings", undefined, undefined, "quick").then(done, done);
});

savedEl.addEventListener("click", (e) => {
  if ((e.target as HTMLElement).closest("#undo")) undo();
});
savedEl.addEventListener("mouseenter", () => clearTimeout(savedTimer));
savedEl.addEventListener("mouseleave", () => {
  if (!savedEl.hidden) armSaved(SAVED_MS);
});

inp.addEventListener("input", () => {
  src = "typed";
  sel = 0;
  arrowPicked = false;
  if (!busy) say("");
  render();
});

/** 空着时方向键在常用、最近用过里选：左右挪一个，上下换一排（到同一列，那一排短就到最后一个），从第一排再往上（或第一个再往左）回到输入框；回车、空格打开 */
function emptyKey(e: KeyboardEvent) {
  const n = recents.length;
  if (/^Arrow(Right|Down|Left|Up)$/.test(e.key) && n) {
    e.preventDefault();
    let r = rowStarts.length - 1;
    while (r > 0 && rowStarts[r] > pinSel) r--;
    const to = (row: number) => Math.min(rowStarts[row] + pinSel - rowStarts[r], (rowStarts[row + 1] ?? n) - 1);
    if (pinSel < 0) pinSel = e.key === "ArrowRight" || e.key === "ArrowDown" ? 0 : -1;
    else if (e.key === "ArrowRight") pinSel = Math.min(pinSel + 1, n - 1);
    else if (e.key === "ArrowLeft") pinSel -= 1;
    else if (e.key === "ArrowDown") pinSel = r + 1 < rowStarts.length ? to(r + 1) : pinSel;
    else pinSel = r > 0 ? to(r - 1) : -1;
    paintPins();
  } else if (e.key === "Enter" || (e.key === " " && pinSel >= 0)) {
    // 空格只在选中了图标时算打开，不然就是打了个空格
    e.preventDefault();
    if (pinSel >= 0 && recents[pinSel]) launch(recents[pinSel]);
    else close();
  }
}

inp.addEventListener("keydown", (e) => {
  // 输入法还在选字时，回车、方向键是给输入法的
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === "Alt") return e.preventDefault();
  // 空格启动：用方向键选中的程序、或者「像程序名」排第一（还没打空格）时，空格打开它；别的时候照常打空格
  if (e.key === " " && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && spaceNow(e.isComposing)) {
    e.preventDefault();
    return void run(sel, "open");
  }
  // 输入框空着、没带图、不是 2FA 快捷键打开的：下面是常用的那几排
  const blank = !inp.value.trim() && !pics.length && !otpMode;
  // Alt + 数字：空着时打开常用里的第几个，打了字（或带着图）时执行第几行
  if (e.altKey && /^Digit[1-9]$/.test(e.code)) {
    e.preventDefault();
    const n = Number(e.code.slice(5)) - 1;
    if (blank) {
      if (recents[n]) launch(recents[n]);
    } else run(n);
    return;
  }
  // 只带着图、还没写字时，回车是「存成笔记」那一行（以前这里当成空着，回车就关掉了，图也丢了）
  if (blank) return emptyKey(e);
  if ((e.key === "ArrowDown" || e.key === "ArrowUp") && rows.length) {
    e.preventDefault();
    sel = (sel + (e.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length;
    arrowPicked = true;
    paint();
  } else if (e.key === "Tab") {
    // Tab：跳到另一种（「只记成笔记」或「记成待办」），再按一次回到「记下来」
    e.preventDefault();
    const only = rows.findIndex((r) => r.kind === "only" || r.kind === "astodo");
    const rec = rows.findIndex((r) => r.kind === "rec");
    const to = only >= 0 && sel !== only ? only : rec;
    if (to >= 0) {
      sel = to;
      arrowPicked = false;
      paint();
    }
  } else if (e.key === "Enter") {
    e.preventDefault();
    run(sel, e.ctrlKey ? "admin" : e.shiftKey ? "dir" : "open");
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c" && inp.selectionStart === inp.selectionEnd) {
    // 搜到的文件：没选中输入框里的字时 Ctrl + C 复制路径
    const r = rows[sel];
    if (r?.kind !== "file") return;
    e.preventDefault();
    copyPath(r.f);
  }
});

document.addEventListener("keydown", (e) => {
  if (saved && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
    e.preventDefault();
    undo();
  } else if (e.key === "Escape") {
    if (!menu.hidden) closeMenu();
    // 带进来的字（选中的、上次没写完的）：第一次 Esc 先清空（可能是不小心选中的，其实想打开程序），再按才关掉
    else if (picked && inp.value) {
      picked = false;
      inp.value = "";
      sel = 0;
      render();
    } else hide();
  }
});

// 窗口跟着内容高度走（菜单打开时要放得下菜单），透明的空白处不挡住后面的程序
let lastH = 0;
function fit() {
  requestAnimationFrame(() => {
    const h = Math.ceil(Math.max(stage.offsetHeight, menu.hidden ? 0 : menu.offsetTop + menu.offsetHeight + 16));
    if (h !== lastH) {
      lastH = h;
      api.fitWindow(h);
    }
  });
}
new ResizeObserver(fit).observe(stage);

// ---------- 打开、关掉 ----------

/** 多行合成一行，太长的截掉 */
const oneLine = (s: string) => s.replace(/\s*\n\s*/g, " ").slice(0, 500);

/** 清空输入框和结果 */
function clear() {
  gen++;
  saveQuick = createQuickSaver();
  busy = false;
  saved = null;
  clearTimeout(savedTimer);
  savedEl.hidden = true;
  card.hidden = false;
  inp.disabled = false;
  inp.value = "";
  clearPics();
  picked = false;
  src = "";
  say("");
  closeMenu();
  rows = [];
  sel = 0;
  arrowPicked = false;
  appFirst = false;
  pinSel = -1;
  notes = null;
  loadingNotes = null;
  otpMode = false;
  otpText = null;
}

function applySettings(s: Settings | null) {
  useAI = !!s?.ai_key;
  setTags(s?.tags);
  setNoteCats(s?.note_cats);
  if (s?.launcher) cfg = s.launcher;
  pinRows = s?.pin_rows ?? 1;
  calcOn = s?.calc ?? true;
  spaceOn = s?.flash_space ?? false;
  webKeys = s?.web_keys ?? [];
  otpPaste = s?.otp_paste ?? false;
}

let openId = 0;
async function reset(id: number) {
  if (id < openId) return;
  openId = id;
  const kept = draft;
  const keptPics = draftPics;
  draft = "";
  draftPics = [];
  clear();
  const g = gen;
  if (keptPics.length) {
    pics = keptPics;
    paintPics();
  }
  stage.classList.remove("gone");
  replay(card);
  // 刚解锁时读库可能慢，先能打字，再刷新常用、下一条待办和验证码。
  inp.focus();
  const [pickedText, otpKey] = await Promise.all([
    id ? api.takeFlashText(id).catch(() => null) : null,
    id ? api.takeFlashOtp().catch(() => false) : false,
  ]);
  if (g !== gen) return;
  // 按的是 2FA 的快捷键：输入框空着，只列 2FA（没写完的字、选中的字都不带进来）
  otpMode = otpKey;
  inp.placeholder = otpMode ? T.otpHint : T.placeholder;
  // 这次按快捷键前在别的程序里选中了文字（多行合成一行，主窗口点「搜索」带来的 ? 也是）就用这次的；没有的话，上次没写完的放回去
  const text = pickedText || kept;
  if (!otpMode && text && !inp.value && src !== "typed") {
    inp.value = oneLine(text);
    picked = true;
    src = pickedText ? "picked" : "kept";
    inp.setSelectionRange(inp.value.length, inp.value.length);
  }
  render();
  const [s, devs, st, rs] = await Promise.all([
    api.getSettings().catch(() => null),
    api.listDevices().catch(() => []),
    api.launcherStats().catch(() => EMPTY_STATS),
    api.listReminders().catch(() => []),
    loadOtps(),
  ]);
  if (g !== gen) return;
  applySettings(s);
  devices = devs;
  stats = st;
  rems = rs;
  render();
}

/** 先清空再藏起来：下次显示时不会先闪一下上次的内容；消失不留动画。keep：没写完的字留着下次放回去（选中文字带进来、一个字没改的不留） */
function close(keep = false) {
  if (stage.classList.contains("gone")) return;
  draft = keep && !saved && (src === "typed" || src === "kept") && inp.value.trim() ? inp.value : "";
  // 粘了图还没记下来：图也留着（交给 draftPics，下面 clear 不会把它们清掉）
  draftPics = keep && !saved ? pics : [];
  if (draftPics.length) pics = [];
  dragUntil = 0;
  stage.classList.add("gone");
  clear();
  renderEmpty();
  // 隐藏窗口时动画帧可能暂停，不能等下次唤醒才执行上次的 hide。
  void win.hide();
}

const hide = (keep = false) => {
  if (!busy) close(keep);
};

win.onFocusChanged(({ payload: focused }) => {
  // 拖动时焦点会交给窗口边框，不算点了别处；点了别处（或者再按一次快捷键）收起时，没写完的字留着
  if (!focused && !dragging) hide(true);
});

// 按住空白处（左边的猫、底下那行字、边上）能把快捷框拖到别处；拖完记下位置（win.rs flash_moved）
let dragging = false;
let moved = false;
let movedTimer = 0;
let clickTimer = 0;
/** 按下去以后这么久之内挪动都算拖的（中途停一下再接着拖也记得住）；显示快捷框时 Rust 摆位置不算 */
let dragUntil = 0;
/** 拖完了（或者只是点了一下没拖）：拖过的记下位置；焦点拿回来，之后点别处照样收起 */
function dragDone() {
  clearTimeout(movedTimer);
  clearTimeout(clickTimer);
  if (!dragging) return;
  dragging = false;
  if (moved) void api.flashMoved();
  void win.setFocus().then(() => inp.focus());
}
stage.addEventListener("mousedown", (e) => {
  if (e.button !== 0 || (e.target as HTMLElement).closest("input, textarea, button, a, .r, .pin, .menu, .saved")) return;
  e.preventDefault();
  dragging = true;
  moved = false;
  dragUntil = Date.now() + 10000;
  void win.startDragging();
  // 一直没挪：当成只是点了一下
  clickTimer = window.setTimeout(() => {
    if (!moved) dragDone();
  }, 800);
});
win.onMoved(() => {
  if (Date.now() > dragUntil) return;
  moved = true;
  clearTimeout(clickTimer);
  clearTimeout(movedTimer);
  movedTimer = window.setTimeout(() => {
    if (dragging) dragDone();
    else void api.flashMoved();
  }, 400);
});

$("#who").innerHTML = `<span class="cat">${head("normal", 26)}</span><span class="nocat">${icon("bell")}</span>`;
inp.placeholder = T.placeholder;
inp.setAttribute("aria-label", T.inputLabel);

listen<number>("flash-open", ({ payload }) => reset(payload));
// 2FA 改了（主窗口里加的、别的电脑同步来的）：重新读，开着的时候跟着变
listen("data-changed", () => void loadOtps().then(() => !busy && !saved && !stage.classList.contains("gone") && render()));
// 2FA 的倒计时每秒走；有验证码过期了重新读
setInterval(() => {
  if (stage.classList.contains("gone") || card.hidden || busy || !rows.some((r) => r.kind === "otp")) return;
  if (otps.some((o) => otpLeft(o) <= 0)) void loadOtps().then(render);
  else render();
}, 1000);
// 按快捷键前在别的程序里选中的文字，复制得慢的随后才到（见 lib.rs open_flash）；已经开始打字了就不管
listen<{ id: number; text: string }>("flash-text", ({ payload }) => {
  if (payload.id !== openId || stage.classList.contains("gone") || otpMode || src === "typed") return;
  // 放回来的上次没写完的、还没动过：换成这次选中的
  if ((inp.value && src !== "kept") || busy || saved) return;
  inp.value = oneLine(payload.text);
  picked = true;
  src = "picked";
  render();
  inp.setSelectionRange(inp.value.length, inp.value.length);
});
picsEl.addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-pdel]");
  if (!b) return;
  const [p] = pics.splice(Number(b.dataset.pdel), 1);
  if (p) URL.revokeObjectURL(p.url);
  paintPics();
  render();
  inp.focus();
});
picsEl.addEventListener("mousedown", (e) => e.preventDefault());
// 粘贴截图（随便哪个截图工具截的、复制的图片）：图片跟着这句话，回车时放进一条笔记。
// 剪贴板里有文字就照常粘文字：从 Word、网页复制文字时，剪贴板里常常还带着一张「图片版」
inp.addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files ?? [])].filter((x) => x.type.startsWith("image/"));
  if (!files.length || e.clipboardData?.getData("text/plain").trim()) return;
  e.preventDefault();
  for (const x of files) void x.arrayBuffer().then((b) => addPic(new Uint8Array(b), x.type));
});
listen("launcher-changed", async () => {
  items = await api.launcherList();
  render();
});
listen<Settings>("settings-changed", (e) => {
  applySettings(e.payload);
  render();
});

// 窗口一般是启动时就藏着建好的（见 win.rs warm_flash），按快捷键才显示；
// 冷启动时也带上请求编号，先显示并接收输入，常用项和提醒随后填入。
void api.launcherList().then(list => { items = list; render(); }).catch(() => {});
const cold = /^#open-(\d+)$/.exec(location.hash);
if (!openId) {
  void reset(cold ? Number(cold[1]) : 0);
  if (cold) void win.show().then(() => win.setFocus()).then(() => inp.focus());
}

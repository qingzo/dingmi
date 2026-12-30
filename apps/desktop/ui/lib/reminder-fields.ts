// 主窗口新建、编辑和随手记草稿共用的时间设置（U24）。
import { icon } from "@shared/icons";
import { bindMonthGrid, monthGridHtml, pickedMonthdays, readMonthly, readRepeatExtras, repeatExtrasHtml } from "@shared/repeat-edit";
import { $, $$, esc, isPaused, isRecurring, parseDT, repeatLabel } from "@shared/util";
import type { Device, Reminder } from "./api";
import { parsedReminder, type ParsedReminder } from "./parse";
import { changeMode, checkSchedule, parseSentence, previewTime, timeFields, type TimeMode } from "./reminder-time";
import { whenText } from "./when";
import { T } from "../text/main";

const common: [TimeMode, string][] = [["none","仅一次"], ["daily","每天"], ["weekdays","工作日"], ["weekly","每周"], ["monthly","每月"]];
const extra: [TimeMode, string, string?][] = [
  ["interval","每几天"], ["month_nth","每月第几个周几","按周次"], ["yearly","每年"],
  ["lunar_yearly","每年农历"], ["date","仅记日期"], ["off","不设时间"],
];
const examples = ["每周五下午 5 点交周报", "每天早上 9 点喝水", "明天下午 3 点取快递", "每月 10 号上午 9 点交房租"];
const week = ["一","二","三","四","五","六","日"];
const I = (key: Parameters<typeof icon>[0]) => icon(key, "s16");

export const sentenceButton = `<button type="button" id="ed-quick" class="btn sm ghost">${I("keyboard")}一句话填写</button>`;
export const sentencePanel = `<div class="db rt-quick" id="ed-sentence" hidden>
  <label class="fl"><span>用一句话写下事项和时间</span>
    <input class="field big" id="ed-words" placeholder="每周五下午 5 点交周报" spellcheck="false"></label>
  <div class="fl"><span>点一句试试</span><div class="rowf">${examples.map(t => `<button class="chipsel" type="button" data-example>${t}</button>`).join("")}</div></div>
  <div id="ed-result" aria-live="polite"></div>
</div>`;

function frequencies(mode: TimeMode) {
  const selected = extra.find(([k]) => k === mode);
  return `<div class="fl"><span>提醒频率</span><div class="rt-modes" role="group" aria-label="提醒频率">
    ${common.map(([k,label]) => `<button type="button" data-freq="${k}" aria-pressed="${k===mode}">${label}</button>`).join("")}
    <label class="rt-more${selected ? " active" : ""}">${selected?.[2] ?? selected?.[1] ?? "更多"}${I("chevron-down")}
      <select id="ed-more" aria-label="更多提醒方式">
        <option value="" disabled ${selected ? "" : "selected"}>更多</option>
        ${extra.map(([k,label]) => `<option value="${k}" ${k===mode ? "selected" : ""}>${label}</option>`).join("")}
      </select>
    </label></div></div>`;
}

export function mountReminderTime(
  drawer: HTMLFormElement, original: Reminder, devices: Device[], draft: boolean,
  applyFields: (item: ParsedReminder) => void, initialGuess?: string,
) {
  const root = $("#ed-schedule", drawer);
  const panel = $("#ed-sentence", drawer);
  const body = $<HTMLFieldSetElement>("#ed-body", drawer);
  const submit = $<HTMLButtonElement>("#ed-submit", drawer);
  const words = $<HTMLInputElement>("#ed-words", panel);
  const heading = $(".dh b", drawer);
  const quick = $("#ed-quick", drawer);
  const input = (id: string) => $<HTMLInputElement>("#"+id, root);
  let fields = timeFields(original);
  let guess = initialGuess ?? (original.vague ? T.d.vagueNow : "");
  let expanded = false;
  let lastWord = "";
  const paused = () => isPaused(original) && isRecurring(fields.repeat);
  // 已有的过期待办仍允许只改标题或备注。
  const keepPast = original.id && !original.allday && !isRecurring(original.repeat) ? original.due_at : undefined;
  const check = (now: Date) => checkSchedule(fields, now, paused(), keepPast);
  const base = () => parseDT(fields.date + " " + (fields.time || "09:00")) ?? new Date();

  function refresh() {
    if (!panel.hidden || !root.isConnected) return;
    const now = new Date();
    const result = check(now);
    const cycle = isRecurring(fields.repeat);
    const todo = fields.mode === "date" || fields.mode === "off";
    heading.textContent = original.id ? (cycle ? "编辑周期提醒" : todo ? T.d.editTodo : "编辑单次提醒")
      : cycle ? T.ui.newCycle : todo ? T.ui.newRem : "新建单次提醒";
    submit.textContent = draft ? T.d.done : original.id ? T.d.save : todo ? "保存待办" : "保存提醒";
    const start = $("#ed-start", root);
    if (start) start.textContent = fields.date ? `从${whenText(fields.date + " 00:00", now, true)}开始` : "选开始日期";
    $("#ed-guess", root).textContent = guess;
    const box = $("#ed-preview", root);
    const text = $("#ed-summary", root);
    const toggle = $("#ed-later-toggle", root);
    const later = $("#ed-later", root);
    const error = "error" in result;
    box.hidden = !error && fields.mode === "none";
    box.classList.toggle("bad", error);
    box.classList.toggle("plain", todo || paused());
    const dates = error ? [] : result.dates;
    const [label, value] = error ? ["请检查", result.error]
      : fields.mode === "off" ? ["仅记录待办", "不定日期，不弹窗"]
      : fields.mode === "date" ? [whenText(result.value.due_at, now, true), "只记日期，不弹窗"]
      : paused() ? ["已暂停", "恢复后再按规则提醒"]
      : ["下次提醒", previewTime(dates[0], now)];
    text.innerHTML = I(error ? "circle-alert" : todo ? "clipboard-list" : paused() ? "clock" : "bell-ring") +
      `<span>${esc(label)}</span><strong>${esc(value)}</strong>`;
    toggle.hidden = dates.length < 2;
    later.hidden = !expanded || toggle.hidden;
    toggle.setAttribute("aria-expanded",String(!later.hidden));
    later.innerHTML = dates.slice(1).map((d,i) => `<div><span>第${i ? "三" : "二"}次</span>${previewTime(d, now)}</div>`).join("");
  }
  function changed() {
    guess = "";
    refresh();
  }

  function renderExtras() {
    const { mode, repeat } = fields;
    const box = $("#ed-extras", root);
    if (mode === "weekly") {
      if (!repeat.days.length) repeat.days = [base().getDay() || 7];
      box.innerHTML = `<div class="rt-week">${week.map((d,i) =>
        `<button type="button" data-wd="${i+1}" aria-pressed="${repeat.days.includes(i+1)}">周${d}</button>`).join("")}</div>
        <div class="inline-row">每 <input class="field" aria-label="间隔周数" type="number" id="ed-wn" min="1" max="${Math.max(8,repeat.every)}" value="${repeat.every || 1}"> 周重复<span class="fhelp">可选多天</span></div>`;
      $$("[data-wd]",box).forEach(btn => btn.onclick = () => {
        btn.setAttribute("aria-pressed", String(btn.getAttribute("aria-pressed") !== "true"));
        repeat.days = $$('[data-wd][aria-pressed="true"]',box).map(b => Number(b.dataset.wd));
        changed();
      });
      const n = input("ed-wn");
      n.oninput = () => { repeat.every = n.valueAsNumber === 1 ? 0 : n.validity.valid && n.value ? n.valueAsNumber : NaN; changed(); };
    } else if (mode === "monthly") {
      const picked = pickedMonthdays(repeat, base());
      if (repeat.kind === "monthly" && !repeat.monthday) repeat.monthday = picked[0];
      box.innerHTML = monthGridHtml(picked, "ed-mgrid", T.d.monthTip);
      // 下方统一预览实际提醒时间，包括开始日期和暂停状态。
      $(".msum",box).remove();
      bindMonthGrid(box, base, () => {
        Object.assign(repeat,readMonthly(box) ?? { kind: "monthly", monthday: 0, monthdays: [] });
        changed();
      });
    } else if (mode === "interval") {
      box.innerHTML = `<div class="inline-row">每 <input class="field" type="number" aria-label="间隔天数" min="1" max="${Math.max(365,repeat.every)}" id="ed-every" value="${repeat.every || 2}"> 天提醒一次</div>`;
      const n = input("ed-every");
      repeat.every = n.valueAsNumber;
      n.oninput = () => { repeat.every = n.validity.valid ? n.valueAsNumber : NaN; changed(); };
    } else if (isRecurring(repeat) && !["daily","weekdays"].includes(mode)) {
      box.innerHTML = repeatExtrasHtml(repeat,mode,base(),"inline-row");
      $$("[hidden]",box).forEach(el => el.remove());
      const sync = () => {
        Object.assign(repeat, readRepeatExtras(box, mode));
        if (mode === "yearly") {
          repeat.month = input("ed-ym").valueAsNumber;
          repeat.monthday = input("ed-yd").valueAsNumber;
        }
      };
      sync();
      box.oninput = () => { sync(); changed(); };
    } else box.hidden = true;
  }

  function choose(mode: TimeMode) {
    if (fields.mode === mode) return;
    fields = changeMode(fields, mode);
    guess = "";
    render();
    ($<HTMLElement>(`[data-freq="${mode}"]`, root) ?? $("#ed-more", root)).focus({ preventScroll:true });
  }

  function render() {
    const {mode, date, time} = fields;
    const clock = `<label class="fl"><span>提醒时间</span><div class="field rt-clock"><input type="time" id="ed-time" value="${esc(time)}" aria-label="提醒时间"></div></label>`;
    const start = `<label class="rt-start" title="从这一天起，按所选频率提醒">${I("calendar-days")}<span id="ed-start"></span>${I("chevron-down")}
      <input type="date" id="ed-date" aria-label="开始日期" value="${esc(date)}"></label>`;
    const dateInput = `<label class="fl"><span>日期</span><input type="date" class="field" id="ed-date" value="${esc(date)}"></label>`;
    root.innerHTML = frequencies(mode) + `<div id="ed-extras" class="repbox"></div>
      ${mode === "off" ? "" : `<div class="rt-pair">${mode === "date" ? dateInput : mode === "none" ? dateInput+clock : clock+start}</div>`}
      <div id="ed-preview" class="rt-preview"><div class="rt-line">
        <div aria-live="polite" id="ed-summary"></div>
        <button type="button" id="ed-later-toggle" class="btn sm ghost icon" aria-label="查看后续提醒" aria-controls="ed-later">${I("chevron-down")}</button>
      </div><div id="ed-later" hidden></div></div>
      <span class="fhelp warn" id="ed-guess"></span>`;
    $$("[data-freq]",root).forEach(btn=>btn.onclick = () => choose(btn.dataset.freq as TimeMode));
    const more = $<HTMLSelectElement>("#ed-more",root);
    more.onchange = () => choose(more.value as TimeMode);
    const dateInputEl = input("ed-date");
    const clockEl = input("ed-time");
    if (dateInputEl) dateInputEl.oninput = () => { fields.date = dateInputEl.value; changed(); };
    if (clockEl) clockEl.oninput = () => { fields.time = clockEl.value; changed(); };
    $("#ed-later-toggle",root).onclick = () => { expanded = !expanded; refresh(); };
    renderExtras();
    refresh();
  }

  function sentence() {
    const now = new Date();
    const text = words.value.trim();
    const result = $("#ed-result",panel);
    submit.disabled = true;
    result.textContent = "";
    result.classList.remove("bad");
    if (!text) return;
    const hit = parseSentence(text, now, devices);
    if ("error" in hit) {
      result.textContent = hit.error;
      result.classList.add("bad");
      return;
    }
    const item = hit.item;
    const t = timeFields(parsedReminder(item),now);
    const staysPaused = isPaused(original) && isRecurring(item.repeat);
    const preview = checkSchedule(t,now,staysPaused);
    if ("error" in preview) {
      result.textContent = preview.error;
      result.classList.add("bad");
      return;
    }
    const current = $<HTMLInputElement>("#ed-title",drawer).value.trim();
    const title = item.title === "时间到了" ? current : item.title;
    const value = staysPaused ? "仍然暂停" : item.allday ? whenText(item.due,now,true)+"，不弹窗" : previewTime(preview.dates[0],now);
    const label = isRecurring(item.repeat) ? repeatLabel(item.repeat)+" · " : "";
    result.innerHTML = `<b>${esc(title || "只填写时间")}</b>${esc(label+value)}${item.guess ? "<br>"+esc(item.guess) : ""}`;
    submit.disabled = false;
    return { item: { ...item, title }, t };
  }

  function showWords(open: boolean) {
    panel.hidden = !open;
    quick.hidden = body.hidden = body.disabled = open;
    $$(".df > :not(#ed-submit):not([data-dclose]):not(.sp)",drawer).forEach(el=>el.hidden=open);
    $("[data-dclose]",$(".df",drawer)).textContent = open ? "返回" : T.cancel;
    submit.disabled = false;
    if (open) {
      heading.textContent = "一句话填写";
      submit.textContent = "填入表单";
      words.value = lastWord;
      sentence();
      words.focus();
      words.select();
    } else {
      refresh();
      quick.focus({ preventScroll:true });
    }
  }
  quick.onclick = () => showWords(true);
  words.oninput = sentence;
  $$("[data-example]",panel).forEach(b=>b.onclick=()=>{
    words.value = b.textContent ?? "";
    sentence();
    words.focus();
  });
  render();
  return {
    refresh,
    // 导航检查只看编辑值，不能用 read() 填入一句话、触发校验或按当前时间推算下次提醒。
    snapshot: () => ({ fields, guess, words: panel.hidden ? "" : words.value }),
    back() {
      if (panel.hidden) return false;
      showWords(false);
      return true;
    },
    read() {
      if (!panel.hidden) {
        const found = sentence();
        if (found) {
          lastWord = words.value;
          fields = found.t;
          guess = found.item.guess;
          applyFields(found.item);
          showWords(false);
          render();
          body.scrollTop = 0;
        }
        return;
      }
      refresh();
      const result = check(new Date());
      if ("error" in result) {
        $("#ed-preview",root).scrollIntoView({ block:"nearest" });
        return;
      }
      return { ...result.value, vague: !!guess, guess };
    },
  };
}

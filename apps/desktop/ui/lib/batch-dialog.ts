import "../styles/batch.css";
import { $, $$, esc, friendlyDT, isPaused, isRunning, repeatLabel, tagList, timeOf } from "@shared/util";
import { T } from "../text/main";
import { api, errText, type TagDef } from "./api";
import { batchRows, batchSelection, canBatch, type BatchRow } from "./batch";

const text = T.batch;

function rowHtml({ entry, disabled, checked }: BatchRow, index: number, pause: boolean) {
  const r = entry.reminder;
  const desc = isRunning(r) ? text.running
    : !pause ? (entry.next_at ? text.next(friendlyDT(entry.next_at)) : text.noNext)
    : isPaused(r) ? text.paused
    : `${repeatLabel(r.repeat, r.due_at)} ${timeOf(r.due_at)}`;
  const badge = r.urgent ? `<span class="tag" style="--c:var(--warn)">${T.urgent}</span>`
    : !pause && entry.suggested ? `<span class="tag" style="--c:var(--ink-2)">${text.suggested}</span>` : "";
  return `<label class="li"><input type="checkbox" value="${index}" ${disabled ? "disabled" : ""} ${checked ? "checked" : ""}>
    <span class="t">${esc(r.title)}<small>${esc(desc)}</small></span>${badge}</label>`;
}

/** 每次打开向后端取清单。确认期间保持这份快照，其他窗口刷新主列表也不更换勾选项。 */
export function openBatch(tag: TagDef, say: (message: string) => void) {
  if (!canBatch(tag.id) || document.querySelector("dialog.batch[open]")) return;
  const box = document.createElement("dialog");
  box.className = "dialog batch";
  box.setAttribute("aria-labelledby", "batch-title");
  box.innerHTML = `<h4 id="batch-title">${esc(text.title(tag.name))}</h4>
    <div class="seg" role="group" aria-label="${T.ui.batch}"><button data-mode="pause">${text.pause}</button><button data-mode="resume">${text.resume}</button></div>
    <div class="batch-rows"></div><p role="status" class="batch-hint"></p>
    <div class="acts"><button class="btn" data-cancel>${T.cancel}</button><button class="btn pri" data-refresh hidden>${text.refresh}</button><button class="btn pri" data-apply disabled></button></div>`;
  document.body.append(box);
  const pauseTab = $<HTMLButtonElement>("[data-mode=pause]", box);
  const resumeTab = $<HTMLButtonElement>("[data-mode=resume]", box);
  const list = $(".batch-rows", box);
  const hint = $(".batch-hint", box);
  const cancel = $<HTMLButtonElement>("[data-cancel]", box);
  const refresh = $<HTMLButtonElement>("[data-refresh]", box);
  const apply = $<HTMLButtonElement>("[data-apply]", box);
  let pausing: BatchRow[] = [], resuming: BatchRow[] = [];
  let pause = true;
  let loaded = false;
  const current = () => pause ? pausing : resuming;
  const stillHere = () => tagList().some(t => t.id === tag.id);

  function updateButton() {
    const n = batchSelection(current()).length;
    apply.textContent = text.action(pause, n);
    apply.disabled = !n;
  }

  function show(isPause: boolean) {
    pause = isPause;
    pauseTab.setAttribute("aria-pressed", String(pause));
    resumeTab.setAttribute("aria-pressed", String(!pause));
    const rows = current();
    const other = pause ? -1 : rows.findIndex(row => !row.entry.suggested);
    list.innerHTML = rows.map((row, i) =>
      (i === other ? `<div class="batch-others">${text.others}</div>` : "") + rowHtml(row, i, pause)
    ).join("");
    list.scrollTop = 0;
    hint.textContent = rows.length ? (pause ? text.pauseHint : text.resumeHint) : (pause ? text.empty : text.noPaused);
    updateButton();
  }

  function failed(err: unknown) {
    // 旧版本号不能重复提交。重新取清单后仍需用户确认一次。
    pauseTab.disabled = resumeTab.disabled = apply.hidden = true;
    cancel.disabled = false;
    list.innerHTML = "";
    hint.classList.add("err");
    hint.textContent = errText(err);
    refresh.hidden = !stillHere();
    (refresh.hidden ? cancel : refresh).focus();
  }

  async function preview() {
    pauseTab.disabled = resumeTab.disabled = refresh.hidden = apply.hidden = true;
    hint.classList.remove("err");
    hint.textContent = text.loading;
    try {
      const entries = await api.batchPreview(tag.id);
      if (!box.open) return;
      if (!stillHere()) return failed(text.changed);
      pausing = batchRows(tag.id, entries, true, loaded ? pausing : undefined);
      resuming = batchRows(tag.id, entries, false, loaded ? resuming : undefined);
      pauseTab.disabled = resumeTab.disabled = apply.hidden = false;
      show(loaded ? pause : !resuming.length || pausing.some(row => row.checked));
      if (loaded && current().length) hint.textContent = text.recheck;
      loaded = true;
      (pause ? pauseTab : resumeTab).focus();
    } catch (err) {
      if (box.open) failed(err);
    }
  }

  pauseTab.onclick = () => show(true);
  resumeTab.onclick = () => show(false);
  list.onchange = e => {
    const input = e.target as HTMLInputElement;
    current()[Number(input.value)].checked = input.checked;
    updateButton();
  };
  cancel.onclick = () => box.close();
  refresh.onclick = preview;
  apply.onclick = async () => {
    if (apply.disabled || apply.hidden) return;
    const selected = batchSelection(current());
    if (!selected.length) return;
    if (!stillHere()) return failed(text.changed);
    pauseTab.disabled = resumeTab.disabled = cancel.disabled = apply.disabled = true;
    for (const input of $$<HTMLInputElement>("input", list)) input.disabled = true;
    apply.textContent = T.saving;
    try {
      const n = await api.batchApply(tag.id, pause, selected);
      box.close();
      say(text.done(pause, n));
    } catch (err) {
      failed(err);
    }
  };
  box.oncancel = e => { if (cancel.disabled) e.preventDefault(); };
  box.onclose = () => box.remove();
  box.showModal();
  void preview();
}

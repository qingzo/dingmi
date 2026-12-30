// 按分类操作周期提醒。勾选、时间和提交的版本号都来自同一次预览。
import { isPaused, isRecurring, isRunning, isUndated } from "@shared/util";
import type { BatchEntry } from "./api";

export interface BatchRow {
  entry: BatchEntry;
  disabled: boolean;
  checked: boolean;
}

/** 侧栏的「周期」跨分类汇总，不能当作一个具体分类来批量操作。 */
export function canBatch(tag: string | null): tag is string {
  return !!tag && tag !== "cycle";
}

export function batchRows(tag: string, entries: BatchEntry[], pause: boolean, previous?: BatchRow[]): BatchRow[] {
  if (!canBatch(tag)) return [];
  // 重新查看只沿用上次明确选中的同一条记录。即使全部取消，也不能重新套用默认勾选。
  const selected = previous && new Map(previous.filter(row => row.checked && !row.disabled).map(({ entry }) => [entry.uid, entry]));
  const rows: BatchRow[] = [];
  for (const entry of entries) {
    const r = entry.reminder;
    if (r.tag !== tag || r.uid !== entry.uid || r.id !== entry.id || r.deleted_at || r.done || isUndated(r) || !isRecurring(r.repeat)) continue;
    const paused = isPaused(r);
    if (!pause && !paused) continue;
    const disabled = isRunning(r) || (pause ? paused : !entry.next_at);
    const old = selected?.get(entry.uid);
    const checked = selected
      ? !!old && old.id === entry.id && old.ver === entry.ver && old.suggested === entry.suggested
      : pause ? !r.urgent : entry.suggested;
    rows.push({ entry, disabled, checked: !disabled && checked });
  }
  // 恢复时，其他来源的暂停另列一组。仅在打开预览时分组，取消勾选不改变顺序。
  if (!pause) rows.sort((a, b) => Number(b.entry.suggested) - Number(a.entry.suggested));
  return rows;
}

export function batchSelection(rows: BatchRow[]) {
  return rows.filter(row => !row.disabled && row.checked).map(({ entry: { uid, ver, reminder, next_at } }) =>
    isPaused(reminder) ? { uid, ver, next_at } : { uid, ver });
}

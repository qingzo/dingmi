import { MAX_NOTE_DEPTH, noteCatAll, noteCatDef, noteCatUp } from "@shared/util";

/** 笔记本列表、侧栏计数和组件「待看」都包含指定文件夹及其子文件夹。 */
export function notesInFolder<T extends { tag: string | null }>(notes: T[], folder: string): T[] {
  if (folder === "all") return notes;
  if (folder === "none") return notes.filter(n => !noteCatDef(n.tag));
  const scope = new Set(noteCatAll(folder));
  return notes.filter(n => n.tag !== null && scope.has(n.tag));
}

/** 跨窗口打开时定位到笔记自己的文件夹，已删除的分类与未分类走同一入口。 */
export function noteDestination(tag: string | null) {
  const folder = noteCatDef(tag)?.id ?? "none";
  const parents: string[] = [];
  for (let p = noteCatUp(folder); p && parents.length < MAX_NOTE_DEPTH; p = noteCatUp(p.id)) {
    parents.push(p.id);
  }
  return { folder, parents };
}

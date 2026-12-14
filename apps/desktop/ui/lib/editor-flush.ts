import { emit, emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Note } from "./api";

// 退出、隐藏窗口回收、转换共用互斥的编辑器锁。操作取消或超时一定解锁。
let lock = "";
let timer = 0;
function freeze(token: string) {
  if (lock || !/^[a-f0-9]{32}$/.test(token)) return false;
  lock = token;
  document.body.inert = true;
  timer = window.setTimeout(() => thaw(token), 30_000);
  return true;
}
function thaw(token: string) {
  if (lock !== token) return;
  clearTimeout(timer);
  lock = "";
  document.body.inert = false;
}
export const frozen = () => !!lock;

export function onEditorFlush(save: () => Promise<boolean>) {
  void listen<string>("editor-release", ({ payload }) => thaw(payload));
  void listen<string>("editor-flush", async ({ payload: token }) => {
    if (!/^[a-f0-9]{32}$/.test(token)) return;
    const acquired = freeze(token);
    const ok = acquired && await save().catch(() => false) && lock === token;
    if (!ok && acquired) thaw(token);
    await emit("editor-saved-" + token, [getCurrentWindow().label, ok]);
  });
}

export function onConvert(save: () => Promise<Note | null>) {
  void listen<string>("note-prepare", async ({ payload: token }) => {
    if (!/^[a-f0-9]{32}$/.test(token)) return;
    const acquired = freeze(token);
    const note = acquired ? await save().catch(() => null) : null;
    if (!note && acquired) thaw(token);
    await emitTo("main", "note-ready-" + token, lock === token ? note : null);
  });
  void listen<string>("note-converted", ({ payload }) => {
    if (lock === payload && lock) void getCurrentWindow().destroy();
  });
}

export async function withDetachedNote<T>(n: Note, convert: (current: Note) => Promise<T>) {
  const token = crypto.randomUUID().replaceAll("-", "");
  const target = "note-" + n.id;
  let finish!: (note: Note | null) => void;
  const ready = new Promise<Note | null>(resolve => { finish = resolve; });
  const off = await listen<Note | null>("note-ready-" + token, e => finish(e.payload));
  const deadline = window.setTimeout(() => finish(null), 8000);
  let done = false;
  try {
    await emitTo(target, "note-prepare", token);
    const fresh = await ready;
    if (!fresh || fresh.id !== n.id || fresh.uid !== n.uid) throw new Error("独立窗口尚未确认保存，请检查笔记后重试");
    const result = await convert(fresh);
    done = true;
    return result;
  } finally {
    clearTimeout(deadline);
    off();
    await emitTo(target, done ? "note-converted" : "editor-release", token).catch(() => {});
  }
}

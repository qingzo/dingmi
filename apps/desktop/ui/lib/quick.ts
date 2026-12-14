// 一句话直接保存：快捷框和桌面组件共用。一边打字一边预览会被理解成什么，回车后由 AI（或本地规则）拆开存好
import { api, newNote, type Device, type Note, type Reminder } from "./api";
import { guessNoteCat, inputProblem, ReminderInputError, parseLocal, saveParsed, smartParse, wholeTodo, type ParsedItem, type ParsedNote } from "./parse";
import { friendlyDay, friendlyDT, isRecurring, NO_DATE, repeatLabel } from "@shared/util";

/** 本地规则先猜一下：会不会记成提醒（几点、怎么重复、只在哪台电脑）、顺不顺便记笔记 */
export function guess(v: string, devices: Device[]) {
  const items = parseLocal(v, new Date(), devices);
  const r = items.find((i) => i.type === "reminder");
  const rem = r && r.type === "reminder" ? r : undefined;
  return {
    problem: inputProblem(items) || (rem?.due === NO_DATE ? rem.detail : ""),
    reminder: rem && {
      /** 待办写「待办」；只有日期的不写钟点 */
      when: (rem.due === NO_DATE ? "待办" : rem.allday ? friendlyDay(rem.due) : friendlyDT(rem.due)) + (isRecurring(rem.repeat) ? " · " + repeatLabel(rem.repeat, rem.due) : "") + (rem.urgent ? " · 紧急" : ""),
      title: rem.title,
      /** 说得含糊时先定的时间怎么来的（接着补一句时间，这里马上就变） */
      guess: rem.guess,
    },
    /** 一句话拆出了几条提醒 */
    count: items.filter((i) => i.type === "reminder").length,
    note: items.some((i) => i.type === "note"),
    place: rem?.only_on.length ? (devices.find((d) => d.uid === rem.only_on[0])?.name ?? "") : "",
  };
}

/** 「只记成笔记」：不设提醒，整句存成一条笔记 */
export function noteOnly(v: string): ParsedNote {
  const first = v.split("\n")[0];
  return { type: "note", title: first.length > 20 ? first.slice(0, 20) + "…" : first, body: v, tag: guessNoteCat(v), link: false };
}

/** 一起带着的图片（快捷框里粘贴的截图、截图记下来的那张，需求-1.x 第 42.6 节） */
export interface Pic {
  bytes: Uint8Array;
  mime: string;
  name: string;
}

/** 认出是不是同一张图（粘了两次）：大小 + 内容算个指纹（FNV-1a） */
export function picKey(b: Uint8Array): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 0x01000193);
  return `${b.length}:${(h >>> 0).toString(16)}`;
}

export interface Saved {
  /** 拆出来的条目 */
  items: ParsedItem[];
  /** 存好的（撤销时删掉这些） */
  reminders: Reminder[];
  notes: Note[];
  /** 想用 AI、但 AI 没成功，按本地规则存的 */
  aiFailed: boolean;
}

/** 拆开存好；asNote 时只记成笔记，"todo" 时整句记成一条待办（快捷框里按 Tab 换的，需求-1.x 第 47.1 节）；带着的图片挂在记下的待办上（attachPics） */
export async function quickSaveAll(v: string, useAI: boolean, devices: Device[], asNote: boolean | "todo" = false, pics: Pic[] = []): Promise<Saved> {
  return createQuickSaver()(v, useAI, devices, asNote, pics);
}

/** 一个输入框只保留最近一次未完成的提交。相同内容重试时接着写，替换原句时重新解析。 */
export function createQuickSaver() {
  let pending: { text: string; mode: boolean | "todo"; saved: Saved; uploads: Map<Pic, string> } | undefined;
  return async (v: string, useAI: boolean, devices: Device[], asNote: boolean | "todo" = false, pics: Pic[] = []): Promise<Saved> => {
    if (!pending || pending.text !== v || pending.mode !== asNote) {
      pending = undefined;
      const res = asNote === "todo" ? { items: [wholeTodo(v)], error: undefined }
        : asNote ? { items: [noteOnly(v)], error: undefined } : await smartParse(v, useAI, 12000, devices);
      const saved: Saved = { items: res.items, reminders: [], notes: [], aiFailed: useAI && !asNote && !!res.error };
      pending = { text: v, mode: asNote, saved, uploads: new Map() };
    }
    const { saved, uploads } = pending;
    try {
      await saveParsed(saved.items, saved);
      if (pics.length) await attachPics(saved, v, pics, uploads);
      pending = undefined;
      return saved;
    } catch (err) {
      if (!saved.reminders.length && !saved.notes.length) {
        pending = undefined;
        throw err;
      }
      const why = err instanceof Error ? err.message : String(err);
      const partial = saved.reminders.length + saved.notes.length < saved.items.length;
      throw new ReminderInputError(`${partial ? "部分内容已保存" : "文字已保存，图片未传完"}（${why}），按回车继续。`);
    }
  };
}

/** 带着的图片（需求-1.x 第 47.1 节）：记下了待办（一句话的、按 Tab 记成待办的）就挂在第一条待办上；只记成了笔记就放进第一条笔记，
 *  接在正文后面；什么都没记下（只粘了图、没写字）就新建一条笔记放进去 */
export async function attachPics(saved: { reminders: Reminder[]; notes: Note[] }, v: string, pics: Pic[], uploads = new Map<Pic, string>()) {
  const r = saved.reminders[0];
  if (r) {
    for (const p of pics) {
      if (!uploads.has(p)) uploads.set(p, await api.addReminderPic(p.bytes, p.mime, r.uid, p.name));
    }
    return;
  }
  let note = saved.notes[0];
  if (!note) {
    note = await api.saveNote(newNote({ title: v.split("\n")[0].slice(0, 20), body: v }));
    saved.notes.push(note);
  }
  const md: string[] = [];
  for (const p of pics) {
    if (!uploads.has(p)) uploads.set(p, await api.saveAttachment(p.bytes, p.mime, note.uid, p.name));
    md.push(`![](att:${uploads.get(p)})`);
  }
  saved.notes[saved.notes.indexOf(note)] = await api.saveNote({ ...note, body: [note.body.trim(), md.join("\n")].filter(Boolean).join("\n\n") });
}

/** 拆开存好，回存了哪些 */
export async function quickSaveItems(v: string, useAI: boolean, devices: Device[]): Promise<ParsedItem[]> {
  return (await quickSaveAll(v, useAI, devices)).items;
}

/** 撤销刚记下的：删掉，再从回收站里彻底删除（本来就不想要） */
export async function undoSaved(s: Saved) {
  for (const n of s.notes) {
    await api.deleteNote(n.id);
    await api.trashAction("note", n.id, "purge");
  }
  for (const r of s.reminders) {
    await api.deleteReminder(r.id);
    await api.trashAction("reminder", r.id, "purge");
  }
}

import type { Note } from "./api";

/** 编辑器销毁后，已提交的快照仍留在队列里，直到写入成功或用户选择放弃。 */
export class NoteWrites {
  private pending = new Map<object, Promise<boolean>>();
  readonly failed = new Map<object, { draft: Note; reason: string; retry: () => Promise<boolean> }>();
  constructor(private changed: () => void = () => {}) {}

  busy(key: object) { return this.pending.has(key); }
  forget(key: object) {
    if (this.failed.delete(key)) this.changed();
  }
  enqueue(key: object, draft: Note, write: () => Promise<void>): Promise<boolean> {
    const next = async () => {
      try {
        await write();
        this.forget(key);
        return true;
      } catch (e) {
        this.failed.set(key, { draft, reason: e instanceof Error ? e.message : String(e), retry: () => this.enqueue(key, draft, write) });
        this.changed();
        return false;
      }
    };
    const task = (this.pending.get(key) ?? Promise.resolve()).then(next).finally(() => {
      if (this.pending.get(key) === task) this.pending.delete(key);
    });
    this.pending.set(key, task);
    return task;
  }
  // 转换或打开独立窗口时只等这一篇。真正退出时仍须确认所有失败的快照。
  async waitForNote(id: number) {
    const matches = (key: object) => key instanceof NoteSession && key.base.id === id;
    while (true) {
      const keys = [...this.pending.keys()].filter(matches);
      if (!keys.length) return ![...this.failed.keys()].some(matches);
      await Promise.all(keys.map(key => this.wait(key)));
    }
  }
  async wait(key?: object) {
    if (key) {
      while (this.pending.has(key)) await this.pending.get(key);
      return !this.failed.has(key);
    }
    while (this.pending.size) await Promise.all(this.pending.values());
    return !this.failed.size;
  }
}

/** 每个编辑会话沿用上一次成功写入的版本，连写新笔记时只创建一次。 */
export class NoteSession {
  constructor(public base: Note) {}
  async commit(draft: Note, persist: (n: Note, expected?: Note) => Promise<Note>) {
    const base = this.base;
    const saved = await persist({ ...base, title: draft.title, body: draft.body, tag: draft.tag }, base.id ? base : undefined);
    this.base = saved;
    return saved;
  }
}

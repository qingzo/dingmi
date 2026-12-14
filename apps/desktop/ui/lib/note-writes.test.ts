import { describe, expect, it, vi } from "vitest";
import { newNote, type Note } from "./api";
import { NoteSession, NoteWrites } from "./note-writes";
import { QueueSound } from "./queue-sound";
import { ringsHere } from "@shared/util";

describe("笔记保存", () => {
  it("新建和后续输入串行，退出等到最后一版写完", async () => {
    const queue = new NoteWrites();
    const key = new NoteSession(newNote());
    const versions: [number, string, string | undefined][] = [];
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    async function persist(n: Note, expected?: Note) {
      versions.push([n.id, n.body, expected?.body]);
      await hold;
      return { ...n, id: 8, uid: "same" };
    }
    function type(body: string) {
      const draft = newNote({ body });
      return queue.enqueue(key, draft, async () => { await key.commit(draft, persist); });
    }
    void type("一");
    const saved = queue.wait();
    void type("一二");
    await Promise.resolve();
    expect(versions).toEqual([[0, "一", undefined]]);
    expect(queue.busy(key)).toBe(true);
    release();
    expect(await saved).toBe(true);
    expect(versions).toEqual([[0, "一", undefined], [8, "一二", "一"]]);
    expect(key.base.body).toBe("一二");
  });

  it("切走编辑器后写入失败仍留原文，重试成功后才准许退出", async () => {
    const queue = new NoteWrites();
    const key = {};
    const draft = newNote({ body: "未写入" });
    const write = vi.fn().mockRejectedValueOnce(new Error("空间不足")).mockResolvedValue(undefined);
    void queue.enqueue(key, draft, write);
    expect(await queue.wait()).toBe(false);
    const failure = queue.failed.get(key)!;
    expect(failure.draft.body).toBe("未写入");
    expect(failure.reason).toBe("空间不足");
    await failure.retry();
    expect(write).toHaveBeenCalledTimes(2);
    expect(await queue.wait()).toBe(true);
  });

  it("未保存的另一篇不阻止当前笔记转换，但仍需拦截退出", async () => {
    const queue = new NoteWrites();
    const a = new NoteSession(newNote({ id: 1 }));
    void queue.enqueue(a, a.base, async () => { throw Error("fail"); });
    expect(await queue.waitForNote(1)).toBe(false);
    expect(await queue.waitForNote(2)).toBe(true);
    expect(await queue.wait()).toBe(false);
  });

  it("后续快照成功只消除本篇的错误", async () => {
    const queue = new NoteWrites();
    const a = {}, b = {};
    const fail = async () => { throw Error("fail"); };
    void queue.enqueue(a, newNote(), fail);
    void queue.enqueue(b, newNote(), fail);
    void queue.enqueue(a, newNote(), async () => {});
    expect(await queue.wait(a)).toBe(true);
    expect(await queue.wait()).toBe(false);
    expect([...queue.failed.keys()]).toEqual([b]);
  });
});

describe("提醒队列", () => {
  it("暂停其他提醒不打断当前铃声，暂停正在响的才切换", () => {
    const sound = new QueueSound();
    const stop = vi.fn();
    sound.play(1, () => stop);
    expect(sound.reconcile([{ id: 1 }])).toBe(false);
    expect(stop).not.toHaveBeenCalled();
    expect(sound.reconcile([{ id: 2 }])).toBe(true);
    expect(sound.reconcile([])).toBe(false);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("手动静音后不能因刷新或切换卡片再次响起", () => {
    const sound = new QueueSound();
    const stop = vi.fn();
    sound.play(1, () => stop);
    sound.stop();
    expect(sound.reconcile([{ id: 2 }])).toBe(false);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("只在原电脑响的提醒不进便携版倒计时", () => {
    expect(ringsHere({ only_on: ["original"] }, "portable")).toBe(false);
    expect(ringsHere({ only_on: ["original"] })).toBe(false);
    expect(ringsHere({ only_on: ["portable"] }, "portable")).toBe(true);
    expect(ringsHere({ only_on: [] })).toBe(true);
  });
});

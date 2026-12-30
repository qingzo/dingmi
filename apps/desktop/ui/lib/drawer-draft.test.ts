import { describe, expect, it, vi } from "vitest";
import { trackDrawerDraft } from "./drawer-draft";

describe("离开待办抽屉", () => {
  it("新建和预填表单以打开时为基准，连续导航不重置修改，也不释放图片", () => {
    const fields = { title: "周报", detail: "", subs: [{ text: "整理", done: false }], pics: ["blob:预填"] };
    const release = vi.fn();
    const draft = trackDrawerDraft(() => fields, release);
    expect(draft.changed()).toBe(false);
    fields.title = "";
    expect(draft.changed()).toBe(true);
    expect(draft.changed()).toBe(true);
    fields.title = "周报";
    fields.subs[0].done = true;
    expect(draft.changed()).toBe(true);
    fields.subs[0].done = false;
    fields.detail = "补充";
    expect(draft.changed()).toBe(true);
    fields.detail = "";
    expect(draft.changed()).toBe(false);
    expect(release).not.toHaveBeenCalled();
    draft.release?.();
    expect(release).toHaveBeenCalledOnce();
  });

  it("未填入的一句话、暂时无效的时间和原地修改的周期都受保护", () => {
    const time = { words: "", time: "09:00", repeat: { days: [1] } };
    const draft = trackDrawerDraft(() => time);
    time.words = "每周";
    expect(draft.changed()).toBe(true);
    time.words = "";
    time.time = "";
    expect(draft.changed()).toBe(true);
    time.time = "09:00";
    time.repeat.days.push(3);
    expect(draft.changed()).toBe(true);
    time.repeat.days.pop();
    expect(draft.changed()).toBe(false);
  });

  it("粘图入队立即拦截，保存等最后一批。读完后仍保护新增图和删除已有图", async () => {
    const pics: string[] = [];
    const dropPics: string[] = [];
    const draft = trackDrawerDraft(() => ({ pics, dropPics }));
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const first = draft.addPics(async () => {});
    expect(draft.changed()).toBe(true);
    const last = draft.addPics(async () => { await pending; pics.push("blob:截图"); });
    const saving = draft.readingPics;
    await first;
    expect(draft.readingPics).toBe(saving);
    expect(draft.changed()).toBe(true);
    expect(pics).toEqual([]);
    finish();
    await saving;
    expect(pics).toEqual(["blob:截图"]);
    await last;
    expect(draft.readingPics).toBeUndefined();
    expect(draft.changed()).toBe(true);
    pics.pop();
    expect(draft.changed()).toBe(false);
    dropPics.push("原图");
    expect(draft.changed()).toBe(true);
  });

  it("读图失败会通知等待保存的调用方，仍能继续加图和修改", async () => {
    const pics: string[] = [];
    const draft = trackDrawerDraft(() => pics);
    const first = draft.addPics(async () => { throw new Error("读取失败"); });
    await Promise.all([expect(first).rejects.toThrow("读取失败"), expect(draft.readingPics).rejects.toThrow("读取失败")]);
    expect(draft.changed()).toBe(false);
    await draft.addPics(async () => { pics.push("blob:补图"); });
    expect(draft.changed()).toBe(true);
  });
});

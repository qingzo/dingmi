import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import { createQuickSaver, type Pic } from "./quick";

const pics: Pic[] = [1, 2].map(n => ({ name: n + ".png", bytes: new Uint8Array([n]), mime: "image/png" }));
const text = "下周开始每天9点打卡";

describe("桌面组件提交失败后重试", () => {
  beforeEach(() => {
    vi.useFakeTimers().setSystemTime(new Date(2026, 11, 14, 10, 30));
    vi.spyOn(api, "saveReminder").mockImplementation(async r => ({ ...r, id: 1, uid: "rem" }));
    vi.spyOn(api, "addReminderPic").mockResolvedValue("ok");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("一批中有错误时不先写入前一条，改写后仍可带图保存", async () => {
    const save = createQuickSaver();
    await expect(save("明天九点开会，后天25点取快递", false, [], false, pics)).rejects.toThrow();
    expect(api.saveReminder).not.toHaveBeenCalled();
    await save(text, false, [], false, pics);
    expect(api.saveReminder).toHaveBeenCalledTimes(1);
    expect(api.addReminderPic).toHaveBeenCalledTimes(2);
  });

  it("写入失败后重试原句，成功后相同输入可以再次新建", async () => {
    const save = createQuickSaver();
    vi.mocked(api.saveReminder).mockRejectedValueOnce(new Error("写入失败"));
    await expect(save(text, false, [], false, pics)).rejects.toThrow("写入失败");
    expect(api.addReminderPic).not.toHaveBeenCalled();
    await save(text, false, [], false, pics);
    expect(api.addReminderPic).toHaveBeenCalledTimes(2);
    await save(text, false, []);
    expect(api.saveReminder).toHaveBeenCalledTimes(3);
  });

  it("第二张上传中断只补第二张，提醒只创建一次", async () => {
    const save = createQuickSaver();
    vi.mocked(api.addReminderPic).mockResolvedValueOnce("first").mockRejectedValueOnce(new Error("图片中断"));
    await expect(save(text, false, [], false, [...pics])).rejects.toThrow("图片中断");
    const result = await save(text, false, [], false, [...pics]);
    expect(result.reminders).toHaveLength(1);
    expect(api.saveReminder).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.addReminderPic).mock.calls.map(c => c[3])).toEqual(["1.png", "2.png", "2.png"]);
  });

  it("多条中第二条失败只补第二条，图片仍挂第一条", async () => {
    const save = createQuickSaver();
    const multi = "明天9点开会，后天15点交报告";
    vi.mocked(api.saveReminder).mockImplementationOnce(async r => ({ ...r, uid: "first", id: 3 })).mockRejectedValueOnce(new Error("失败"));
    await expect(save(multi, false, [], false, pics)).rejects.toThrow();
    const result = await save(multi, false, [], false, pics);
    expect(result.reminders.map(r => r.title)).toEqual(["开会", "交报告"]);
    expect(api.saveReminder).toHaveBeenCalledTimes(3);
    expect(vi.mocked(api.addReminderPic).mock.calls.map(c => c[2])).toEqual(["first", "first"]);
  });

  it("仅粘贴图片时，笔记正文保存中断也不重复添加附件", async () => {
    const save = createQuickSaver();
    const write = vi.spyOn(api, "saveNote").mockImplementation(async n => ({ ...n, uid: "note", id: 3 }));
    write.mockImplementationOnce(async n => ({ ...n, uid: "note", id: 3 })).mockRejectedValueOnce(new Error("写入失败"));
    const attachment = vi.spyOn(api, "saveAttachment").mockResolvedValueOnce("a").mockResolvedValueOnce("b");
    await expect(save("截图", false, [], true, pics)).rejects.toThrow();
    const result = await save("截图", false, [], true, pics);
    expect(attachment).toHaveBeenCalledTimes(2);
    expect(result.notes[0].body).toContain("![](att:a)\n![](att:b)");
    expect(write.mock.calls.map(c => c[0].id)).toEqual([0, 3, 3]);
  });
});

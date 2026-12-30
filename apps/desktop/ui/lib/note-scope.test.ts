import { beforeEach, describe, expect, it } from "vitest";
import { setNoteCats } from "@shared/util";
import { notesInFolder, noteDestination } from "./note-scope";
import { widgetList } from "./widget-list";

describe("从组件和搜索定位笔记", () => {
  beforeEach(() => setNoteCats([
    { id: "toread", name: "待看", color: "orange" },
    { id: "next", name: "下月", color: "orange", parent: "toread" },
    { id: "week", name: "周末", color: "green", parent: "next" },
    { id: "other", name: "新项目", color: "blue" },
  ]));

  it("目标被原文件夹排除时，切换到目标文件夹并展开所有上级", () => {
    const notes = [{ id: 5000, tag: "other" }, { id: 4991, tag: "week" }];
    const target = noteDestination(notes[1].tag);
    expect(target).toEqual({ folder: "week", parents: ["next", "toread"] });
    expect(notesInFolder(notes, target.folder)).toEqual([notes[1]]);
    expect(notesInFolder(notes, "toread")).toEqual([notes[1]]);
  });

  it("没有分类和文件夹已被删除的笔记都能定位到原记录", () => {
    const notes = [{ tag: null }, { tag: "gone" }, { tag: "other" }];
    for (const target of notes.slice(0, 2)) {
      const { folder } = noteDestination(target.tag);
      expect(folder).toBe("none");
      expect(notesInFolder(notes, folder)).toContain(target);
    }
    expect(notesInFolder(notes, "all")).toEqual(notes);
  });

  it("五千篇中父级和子级各一千篇，改变上限不影响跳转的总数", () => {
    const notes = Array.from({ length: 5000 }, (_, i) => ({ id: 5000 - i, tag: ["week", "toread", "other", null, "other"][i % 5] }));
    const all = notesInFolder(notes, "toread");
    expect(all).toHaveLength(2000);
    for (const limit of [1, 3, 8, 20]) {
      const { rows, more } = widgetList(all, limit);
      expect(rows.length).toBe(limit);
      expect(more).toBe(2000 - limit);
      expect(rows[0].id).toBe(5000);
    }
  });
});

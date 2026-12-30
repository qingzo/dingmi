/** 只在打开和准备离开时读取表单。比较实际内容，撤回全部修改就能正常跳转。 */
export function trackDrawerDraft(snapshot: () => unknown, release?: () => void) {
  const initial = JSON.stringify(snapshot());
  let readingPics: Promise<void> | undefined;
  return {
    changed: () => !!readingPics || JSON.stringify(snapshot()) !== initial,
    release,
    // 选图、粘图串行去重。从入队起就保护草稿，保存和转笔记也要等最后一批读完。
    get readingPics() { return readingPics; },
    async addPics(read: () => Promise<void>) {
      const next = (readingPics ?? Promise.resolve()).then(read);
      readingPics = next;
      try {
        await next;
      } finally {
        if (readingPics === next) readingPics = undefined;
      }
    },
  };
}

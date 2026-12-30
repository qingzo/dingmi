/** 只截取这一块需要画的行。「今天」用剩下的名额显示已完成，两组共用同一个上限。 */
export function widgetList<T>(items: readonly T[], limit: number, done: readonly T[] = []) {
  const rows = items.slice(0, limit);
  const completed = done.slice(0, limit - rows.length);
  return { rows, completed, more: items.length + done.length - rows.length - completed.length };
}

/** 固定区含留白、日期、输入预览和移动工具条，扣掉的只有已被窗口截短的列表视口。 */
export function widgetLayout(wrap: number, viewport: number, content: number, menuBottom: number, firstRowBottom: number) {
  const fixed = wrap - viewport;
  // 48px 和 .widget-scroll 的滚动下限一致。列表隐藏或折叠后不用补空白。
  const minList = Math.min(content, Math.max(48, firstRowBottom));
  return {
    fixed,
    height: Math.ceil(Math.max(fixed + content, menuBottom)),
    minHeight: Math.ceil(fixed + minList),
  };
}

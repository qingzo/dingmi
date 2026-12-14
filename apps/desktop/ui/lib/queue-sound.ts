/** 一条铃声只属于一个提醒。播放切换、暂停和手动消音都取消原来的循环定时器。 */
export class QueueSound {
  private current?: { id: number; stop: () => void };
  play(id: number, start: () => () => void) {
    this.stop();
    this.current = { id, stop: start() };
  }
  stop() {
    this.current?.stop();
    this.current = undefined;
  }
  /** 返回是否需要给仍在排队的其他提醒换铃声。 */
  reconcile(queue: { id: number }[]) {
    const id = this.current?.id;
    if (id === undefined || queue.some(r => r.id === id)) return false;
    this.stop();
    return queue.length > 0;
  }
}

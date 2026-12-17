/**
 * Runs `fn` at once, then at most once per `ms` while calls keep coming, with
 * one last run after the burst. A run's step messages arrive in quick bursts;
 * the history refreshes on the first and again once the burst is over, never
 * once per message.
 */
export function coalesce(fn: () => void, ms: number): { call(): void; cancel(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending = false;

  const tick = () => {
    if (pending) {
      pending = false;
      fn();
      timer = setTimeout(tick, ms);
    } else {
      timer = null;
    }
  };

  return {
    call() {
      if (timer) {
        pending = true;
        return;
      }
      fn();
      timer = setTimeout(tick, ms);
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
      pending = false;
    },
  };
}

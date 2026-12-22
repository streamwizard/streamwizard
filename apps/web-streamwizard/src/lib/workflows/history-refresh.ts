import { coalesce } from "./coalesce";

/**
 * Keeps the open run history up to date, and only that: `refresh` loads the
 * whole page again, so it runs once when the history opens and then as run
 * messages come in, coalesced so a burst of steps is one or two loads. With
 * the history closed nothing is loaded.
 */
export function createHistoryRefresh(refresh: () => void, ms: number) {
  const burst = coalesce(refresh, ms);
  let open = false;
  return {
    setOpen(next: boolean) {
      if (next === open) return;
      open = next;
      if (open) burst.call();
      else burst.cancel();
    },
    onRunMessage() {
      if (open) burst.call();
    },
  };
}

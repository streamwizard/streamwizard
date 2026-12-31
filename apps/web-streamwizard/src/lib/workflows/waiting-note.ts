import { flowWaitFor } from "@repo/workflows/catalog/flow";
import { BUTTON_EVENT } from "@repo/workflows/waits/waits";

/**
 * What a test says while it waits at this step. Which events a streamer needs
 * is remembered for 30 s (@repo/workflow-intake), so right after a wait opens
 * one can be missed. A button in Discord is looked up at every press.
 */
export function waitingNote({ type, config }: { type: string; config: Record<string, unknown> }): string | null {
  if (type !== flowWaitFor.type || config.event === BUTTON_EVENT) return null;
  return "It can take up to half a minute before we see what happens. Nothing yet? Do it again.";
}

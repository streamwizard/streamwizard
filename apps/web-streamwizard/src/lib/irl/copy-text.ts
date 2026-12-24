import { toast } from "sonner";

/**
 * Copies `value` and says so; `what` is its name at the start of a sentence
 * ("Stream key"). A browser can refuse, so then it says how to do it by hand.
 */
export async function copyText(value: string, what: string, masked = false): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(`${what} copied`);
  } catch {
    const how = masked ? "Show it, then select and copy it." : "Select it and copy it by hand.";
    toast.error(`Couldn't copy it. ${how}`);
  }
}

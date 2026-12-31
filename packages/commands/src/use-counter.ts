import type { CommandUses } from "@repo/supabase/queries/commands/command-uses";

/*
 * Counts how often each command is used, for the Commands page. Added up here
 * and saved once a minute: a busy chat has far too many for a write each.
 * Never who used it.
 */

const EVERY_MS = 60_000;

type UseCounterOptions = {
  save(uses: CommandUses[]): Promise<void>;
  /** What was counted is lost then: after a timeout nobody knows if it was saved, and saving again could count it twice. */
  onError(error: unknown): void;
  now?: () => Date;
};

export function createUseCounter({ save, onError, now = () => new Date() }: UseCounterOptions) {
  let counted = new Map<string, CommandUses>();

  async function flush(): Promise<void> {
    if (counted.size === 0) return;
    const uses = [...counted.values()];
    counted = new Map();
    await save(uses).catch(onError);
  }

  return {
    record(commandId: string, platform: CommandUses["platform"]): void {
      const day = now().toISOString().slice(0, 10);
      const key = `${commandId} ${platform} ${day}`;
      const known = counted.get(key);
      if (known) known.uses++;
      else counted.set(key, { command_id: commandId, platform, day, uses: 1 });
    },
    /** Also for shutdown, or the last minute is lost. */
    flush,
    /** unref'd: it must never be what keeps the process alive. */
    start: () => void setInterval(() => void flush(), EVERY_MS).unref?.(),
  };
}

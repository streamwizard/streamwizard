import { expect, test } from "bun:test";
import type { CommandUses } from "@repo/supabase/queries/commands/command-uses";
import { createUseCounter } from "./use-counter";

function counter(save?: () => Promise<void>) {
  const saved: CommandUses[][] = [];
  const errors: unknown[] = [];
  const clock = { now: new Date("2027-03-16T23:59:00Z") };
  const uses = createUseCounter({ save: async (batch) => (saved.push(batch), save?.()), onError: (error) => void errors.push(error), now: () => clock.now });
  return { uses, saved, errors, clock };
}

test("adds up per command, platform and day, and saves that once", async () => {
  const { uses, saved, clock } = counter();
  uses.record("a", "twitch");
  uses.record("a", "twitch");
  uses.record("a", "discord");
  clock.now = new Date("2027-03-17T00:01:00Z");
  uses.record("a", "twitch");
  await uses.flush();
  await uses.flush();
  expect(saved).toEqual([
    [
      { command_id: "a", platform: "twitch", day: "2027-03-16", uses: 2 },
      { command_id: "a", platform: "discord", day: "2027-03-16", uses: 1 },
      { command_id: "a", platform: "twitch", day: "2027-03-17", uses: 1 },
    ],
  ]);
});

test("a save that fails is told, and isn't tried again", async () => {
  const { uses, saved, errors } = counter(() => Promise.reject(new Error("away")));
  uses.record("a", "twitch");
  await uses.flush();
  await uses.flush();
  expect([saved.length, errors.length]).toEqual([1, 1]);
});

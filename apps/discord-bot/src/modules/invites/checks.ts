import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { listActiveServerIds } from "@repo/supabase/queries/discord/servers/servers";
import { startWorkLoop, type WorkLoop } from "@repo/work-loop";
import type { Client } from "discord.js";
import { lastArrivalsDone } from "./link-extras";
import { inviteTracker } from "./live-tracker";

// A new list of the links of every server that has the tracker on: when the
// bot starts, so there is something to compare with, and now and then after
// that. An event that got lost never stays wrong for longer than this, and a
// server that has it off is no longer followed.

const INTERVAL_MS = 10 * 60_000;
const AT_ONCE = 5;

/** One round. */
export async function checkInvites(client: Client<true>, signal: AbortSignal): Promise<void> {
  const switchedOn = [...(await listActiveServerIds(supabase, "invites"))].filter((guildId) => client.guilds.cache.has(guildId));
  const left = new Set([...switchedOn, ...inviteTracker.servers()]).values();
  const checkOneByOne = async () => {
    for (const guildId of left) {
      if (signal.aborted) return;
      await inviteTracker.refresh(guildId);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, checkOneByOne));
}

let loop: WorkLoop | null = null;

/** Once the bot is connected. */
export function startInviteChecks(client: Client<true>): void {
  loop ??= startWorkLoop({
    intervalMs: INTERVAL_MS,
    pass: (signal) => checkInvites(client, signal),
    onError: (error) => reportError(error, "discord-bot invites: checks"),
  });
}

/** Resolves when everybody who just joined is saved and has what comes with their link, within a few seconds. */
export async function stopInvites(): Promise<void> {
  const checked = loop?.stop();
  loop = null;
  await inviteTracker.stop();
  // Its last look can have told which link somebody used.
  await lastArrivalsDone();
  await checked;
}

import type { Client } from "discord.js";
import { supabase } from "@repo/supabase";
import { listActiveServers } from "@repo/supabase/queries/discord/servers/servers";
import { startWorkLoop, type WorkLoop } from "@repo/work-loop";
import { markCommandsDirty } from "@/modules/commands/schedule";
import { closeQueue, reportWorkflowError } from "./hand-in";
import { workflowIntake } from "./intake";
import { forgetTriggers, freshTriggers, type LiveTrigger, type LiveTriggers } from "./live-triggers";
import { listenToMembers } from "./members";
import { findEndedPolls } from "./polls";
import { serversToWatchAgain, watchRoles } from "./role-watch";

// Reads the live workflows every minute, and after every save in the
// dashboard, and gets the servers ready where they changed: Discord has to show
// a command, and the bot has to know who has a role before it can see a change.

const INTERVAL_MS = 60_000;
/** How long the last events get when the bot stops. */
const STOP_MS = 2_000;

/** The part of an account's workflows that its servers have to be ready for. */
function toGetReady(own: readonly LiveTrigger[]): string {
  const parts = own.flatMap(({ type, config }) =>
    type === "discord.command_used" || type === "discord.role_gained" || type === "discord.role_lost" ? [[type, config]] : [],
  );
  return parts.length === 0 ? "" : JSON.stringify(parts);
}

/** What the servers are ready for, by account. */
const ready = new Map<string, string>();

/** False when it failed, which is reported here: one server doesn't hold up the others. */
async function watchRolesIn(client: Client<true>, guildId: string): Promise<boolean> {
  const guild = client.guilds.cache.get(guildId);
  try {
    if (guild) await watchRoles(guild);
    return true;
  } catch (error) {
    reportWorkflowError(error, "watch roles", guildId);
    return false;
  }
}

async function getServersReady(client: Client<true>, triggers: LiveTriggers): Promise<void> {
  const wanted = new Map([...triggers].map(([userId, own]) => [userId, toGetReady(own)]));
  const changed = new Set([...wanted.keys(), ...ready.keys()].filter((userId) => (wanted.get(userId) ?? "") !== (ready.get(userId) ?? "")));
  if (changed.size === 0) return;
  const [userId] = changed;
  const servers = await listActiveServers(supabase, changed.size === 1 ? { userId } : {});
  const failed = new Set<string>();
  for (const { server } of servers) {
    if (!changed.has(server.user_id)) continue;
    markCommandsDirty(server.guild_id);
    if (!(await watchRolesIn(client, server.guild_id))) failed.add(server.user_id);
  }
  // The next round does the accounts that failed again.
  for (const account of changed) if (!failed.has(account)) ready.set(account, wanted.get(account) ?? "");
}

let hasLookedBack = false;

/** Polls that ended while the bot was away. Once, after a start: from then on Discord tells. */
async function lookBack(client: Client<true>, triggers: LiveTriggers): Promise<void> {
  const accounts = new Set([...triggers].filter(([, own]) => own.some(({ type }) => type === "discord.poll_ended")).map(([userId]) => userId));
  if (accounts.size > 0) {
    for (const { server } of await listActiveServers(supabase)) {
      const guild = accounts.has(server.user_id) ? client.guilds.cache.get(server.guild_id) : undefined;
      if (guild) findEndedPolls(guild);
    }
  }
  hasLookedBack = true;
}

/** One round. */
export async function checkWorkflows(client: Client<true>): Promise<void> {
  forgetTriggers();
  const triggers = await freshTriggers();
  await getServersReady(client, triggers);
  if (!hasLookedBack) await lookBack(client, triggers);
  for (const guildId of serversToWatchAgain()) await watchRolesIn(client, guildId);
}

let loop: WorkLoop | null = null;

/** Once the bot is connected. */
export function startWorkflows(client: Client<true>): void {
  if (!workflowIntake) {
    console.warn("[workflows] REDIS_URL is not set: nothing that happens in a streamer's Discord server starts a workflow");
    return;
  }
  listenToMembers(client);
  loop ??= startWorkLoop({
    intervalMs: INTERVAL_MS,
    pass: () => checkWorkflows(client),
    onError: (error) => reportWorkflowError(error, "live workflows"),
  });
}

/** Something was saved in the dashboard: reads the workflows again now. */
export function workflowsChanged(): void {
  forgetTriggers();
  loop?.wake();
}

/** Resolves when the last events are in the queue, or after two seconds. */
export async function stopWorkflows(): Promise<void> {
  const stopped = loop?.stop();
  loop = null;
  await Promise.race([Promise.all([stopped, closeQueue()]), Bun.sleep(STOP_MS)]);
}

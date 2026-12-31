import { supabase } from "@repo/supabase";
import { listLiveDefinitions, listLiveTriggers, type LiveWorkflowTrigger } from "@repo/supabase/queries/workflows/live-triggers";
import { TtlCache } from "@repo/ttl-cache";
import * as catalog from "@repo/workflows/catalog/discord-triggers";
import { usesValue } from "@repo/workflows/definition/usage";
import { z } from "zod";
import type { WorkflowServer } from "./server";

// Every switched-on workflow that something in a Discord server starts, of all
// streamers together. Most servers have none, so what happens there is looked
// up here in memory and goes no further.

const base = { workflowId: z.string(), changedAt: z.string() };
const TriggerSchema = z.discriminatedUnion("type", [
  z.object({ ...base, type: z.literal("discord.command_used"), config: catalog.discordCommandUsed.config }),
  z.object({ ...base, type: z.literal("discord.button_clicked"), config: catalog.discordButtonClicked.config }),
  z.object({ ...base, type: z.literal("discord.member_joined"), config: catalog.discordMemberJoined.config }),
  z.object({ ...base, type: z.literal("discord.member_left"), config: catalog.discordMemberLeft.config }),
  z.object({ ...base, type: z.literal("discord.rules_agreed"), config: catalog.discordRulesAgreed.config }),
  z.object({ ...base, type: z.literal("discord.server_boosted"), config: catalog.discordServerBoosted.config }),
  z.object({ ...base, type: z.literal("discord.role_gained"), config: catalog.discordRoleGained.config }),
  z.object({ ...base, type: z.literal("discord.role_lost"), config: catalog.discordRoleLost.config }),
  z.object({ ...base, type: z.literal("discord.account_linked"), config: catalog.discordAccountLinked.config }),
  z.object({ ...base, type: z.literal("discord.poll_ended"), config: catalog.discordPollEnded.config }),
  z.object({ ...base, type: z.literal("discord.voice_joined"), config: catalog.discordVoiceJoined.config }),
  z.object({ ...base, type: z.literal("discord.voice_left"), config: catalog.discordVoiceLeft.config }),
]);
export type LiveTrigger = z.output<typeof TriggerSchema>;
export type TriggerType = LiveTrigger["type"];
export type TriggerOf<T extends TriggerType> = Extract<LiveTrigger, { type: T }>;

/** By the account they belong to, the oldest workflow first. */
export type LiveTriggers = ReadonlyMap<string, readonly LiveTrigger[]>;

const EVENT_TYPES = TriggerSchema.options.map(({ shape }) => shape.type.value);

/** Settings that don't fit any more start nothing in the engine either, so those are left out. */
function toTriggers({ workflowId, triggerType, config, changedAt }: LiveWorkflowTrigger): LiveTrigger[] {
  const parsed = TriggerSchema.safeParse({ workflowId, changedAt, type: triggerType, config });
  return parsed.success ? [parsed.data] : [];
}

const ALL = "all";
const MAX_AGE_MS = 60_000;
const recent = new TtlCache<LiveTriggers>({ ttlMs: MAX_AGE_MS });

/** Whether some workflows use a value, by their ids and the value. */
const valueUses = new TtlCache<boolean>({ ttlMs: MAX_AGE_MS });

let latest: LiveTriggers | null = null;
let latestTurn = 0;
let turns = 0;

async function read(): Promise<LiveTriggers> {
  const turn = ++turns;
  const rows = await listLiveTriggers(supabase, EVENT_TYPES);
  const oldestFirst = rows.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const triggers = new Map<string, LiveTrigger[]>();
  for (const row of oldestFirst) {
    const own = triggers.get(row.userId) ?? [];
    own.push(...toTriggers(row));
    triggers.set(row.userId, own);
  }
  // One that was asked for earlier can come in later.
  if (turn > latestTurn) {
    latest = triggers;
    latestTurn = turn;
  }
  return triggers;
}

/** The live workflows, at most a minute old and never from before a save. Throws when they can't be read. */
export async function freshTriggers(): Promise<LiveTriggers> {
  const triggers = await recent.fetch(ALL, read);
  // Not `triggers`: with two reads at once that can be the older one. `latest`
  // is never null here; the rest only narrows the type.
  return latest ?? triggers ?? new Map();
}

/** The same for something that just happened: the last list that could be read, however old. Throws when there never was one. */
export const knownTriggers = async (): Promise<LiveTriggers> => latest ?? freshTriggers();

/** A workflow was saved: the next one who needs them fresh reads them again. */
export function forgetTriggers(): void {
  recent.delete(ALL);
  valueUses.clear();
}

/** The workflows of a server with this trigger: the ones for this server and the ones for all servers of the streamer. */
export function triggersIn<T extends TriggerType>(server: WorkflowServer, triggers: LiveTriggers, type: T): TriggerOf<T>[] {
  const own = triggers.get(server.userId) ?? [];
  return own
    .filter((trigger): trigger is TriggerOf<T> => trigger.type === type)
    .filter(({ config }) => !("serverId" in config) || config.serverId === "" || config.serverId === server.guild.id);
}

/** Whether one of these workflows uses a value under this path, like "event.invite". For a value that takes time to find out. */
export async function anyUses(triggers: readonly LiveTrigger[], path: string): Promise<boolean> {
  const ids = triggers.map(({ workflowId }) => workflowId);
  const load = async () => (await listLiveDefinitions(supabase, ids)).some((definition) => usesValue(definition, path));
  return ids.length > 0 && (await valueUses.fetch(`${path} ${ids.join()}`, load)) === true;
}

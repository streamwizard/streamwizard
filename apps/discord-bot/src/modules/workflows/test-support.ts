import { mock } from "bun:test";
import { createWorkflowIntake } from "@repo/workflow-intake/intake";
import type { DiscordAnswerTo } from "@repo/workflows/command-answer";
import type { NeutralEvent } from "@repo/workflows/events/types";
import { type EventJob, EventJobSchema } from "@repo/workflows/queues";
import * as bot from "@/test/fake-bot";
import { functions, rowsOf, type Row } from "@/test/fake-database";
import { linkServer } from "@/test/fill-server";

// Only for tests: a streamer's server with workflows, and the engine's queue as
// a list. Import this before the code under test, like fake-bot.ts.

/** What is in the engine's queue, in order. */
export const queued: { job: EventJob; jobId: string }[] = [];
/** Where each event's workflow can answer, by the event's id. */
export const answersTo = new Map<string, DiscordAnswerTo | undefined>();
/** The events whose first answer is taken: by the bot itself, or by a test that plays the engine. */
export const answered = new Set<string>();
export const events = (): NeutralEvent[] => queued.map(({ job }) => job.event);

/** "stuck" takes an event and doesn't say so until giveUp(). */
export const redis: { is: "fine" | "away" | "stuck" } = { is: "fine" };
const stuck: ((taken: boolean) => void)[] = [];
export const giveUp = (): void => stuck.splice(0).forEach((answer) => answer(false));

const intake = createWorkflowIntake({
  resolveUserId: async () => null,
  activeEventTypes: async () => [],
  // BullMQ drops a job with an id it has already.
  queue: async (job, jobId) => void (queued.some((other) => other.jobId === jobId) || queued.push({ job: EventJobSchema.parse(job), jobId })),
});
mock.module("@repo/workflow-intake/live", () => ({
  createLiveWorkflowIntake: () => ({
    async handIn(userId: string, event: NeutralEvent, answerTo?: DiscordAnswerTo): Promise<boolean> {
      if (redis.is === "stuck") return new Promise((resolve) => stuck.push(resolve));
      if (redis.is === "away") return false;
      answersTo.set(event.id, answerTo);
      await intake.queueKnown(userId, event);
      return true;
    },
    async takeFirstAnswer(_userId: string, eventId: string): Promise<boolean> {
      const isFree = !answered.has(eventId);
      answered.add(eventId);
      return isFree;
    },
    close: async () => {},
  }),
}));

let made = 0;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** The account a server belongs to, and its Twitch channel. */
export const accountOf = (guildId: string): string => String(rowsOf("discord_servers").find((row) => row.guild_id === guildId)?.user_id);
export const channelOf = (userId: string): string => `channel-${userId.slice(-4)}`;

/** A streamer's server the bot is in. A new account each time, unless `userId` says whose it is. */
export function addServer(row: Row = {}, userId = uuid(++made)): string {
  const id = `9000000000000${1000 + ++made}`;
  linkServer(id, { user_id: userId, ...row });
  if (!rowsOf("integrations_twitch").some((link) => link.user_id === userId)) rowsOf("integrations_twitch").push({ user_id: userId, twitch_user_id: channelOf(userId) });
  bot.inServer(id);
  return id;
}

/** A switched-on workflow of the streamer of this server. Newer than every one before it. */
export function addWorkflow(guildId: string, type: string, config: Row, patch: Row = {}): string {
  const id = uuid(100_000 + ++made);
  const madeAt = new Date(Date.UTC(2026, 0, 1) + made * 60_000).toISOString();
  rowsOf("workflows").push({ id, enabled: true, created_at: madeAt, updated_at: madeAt, ...patch });
  rowsOf("workflow_triggers").push({ workflow_id: id, user_id: accountOf(guildId), event_type: type, trigger_type: type, config });
  return id;
}

export const command = (name: string, config: Row = {}): Row => ({ commandName: name, description: `What ${name} does`, serverId: "", ...config });

export const limitCommands = (max: number): void => void (functions.discord_limits_for_user = () => ({ max_commands: max }));

/** The streamer saved something in the dashboard, and the bot read it again. Needs startWorkflows(). */
export async function save(guildId: string): Promise<void> {
  const { dropServerCaches } = await import("@/modules/servers/sync-server");
  dropServerCaches(guildId);
  await bot.settle();
}

/** What Discord sends, as discord.js gets it: those who listen for the raw event come first. */
export async function fromDiscord(type: string, data: Row): Promise<void> {
  const { client } = await import("@/lib/discord-client");
  (client.ws as unknown as { emit(type: string, data: unknown, shardId: number): boolean }).emit(type, data, 0);
  bot.gateway(type, data);
}

/** What an event says about somebody without roles in a fake server. Their account is as old as their id says. */
export const factsOf = (id: string): Row => ({
  roles: [],
  joinedAt: "2026-01-01T00:00:00.000Z",
  accountCreatedAt: new Date(Number((BigInt(id) >> 22n) + 1420070400000n)).toISOString(),
});

/** Somebody with an id of their own, for a crowd. */
export const person = (n: number): string => `7100000000000${1000 + n}`;

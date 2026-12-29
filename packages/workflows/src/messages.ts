import { z } from "zod";
import { OutcomeNoteSchema } from "./outcome-notes";
import { daysAgo } from "./events/member-values";
import type { DiscordMember, DiscordRef } from "./events/discord-types";
import type { UserRef } from "./events/envelope";
import { type NeutralEvent, NeutralEventSchema, splitChatCommand } from "./events/types";

/**
 * Messages that travel through ws-server between the dashboard and the
 * engine. The dashboard's server actions send the first two with
 * `/internal/broadcast`; the engine reads them from its consumer socket. The
 * engine pushes run progress into the streamer's room for the builder's
 * "Try it" view and the live history.
 */

export const WORKFLOW_MESSAGE_TYPES = {
  /** dashboard → engine: run one workflow now ("Try it", "Replay this event"). */
  test: "workflow.test",
  /** dashboard → engine (and the bot's next cache refresh): a workflow was saved, switched or deleted. */
  changed: "workflow.changed",
  /** engine → the streamer's room: one step finished, or the run ended. */
  run: "workflow.run",
} as const;

/** Longest history line and run error: the columns (`workflow_run_steps.message`, `workflow_runs.error`) take no more. */
export const RUN_TEXT_MAX = 500;

const uuid = z.guid();

export const WorkflowTestMessageSchema = z.object({
  workflowId: uuid,
  /** A sample event (Try it) or a stored one (replay), with a fresh id. */
  event: NeutralEventSchema,
  source: z.enum(["try_it", "replay"]),
});
export type WorkflowTestMessage = z.infer<typeof WorkflowTestMessageSchema>;

export const WorkflowChangedMessageSchema = z.object({ workflowId: uuid });
export type WorkflowChangedMessage = z.infer<typeof WorkflowChangedMessageSchema>;

const outcome = z.enum(["ok", "skipped", "failed", "rescheduled"]);
const status = z.enum(["succeeded", "failed", "skipped", "cancelled"]);

export const WorkflowRunMessageSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("step"),
    runId: uuid,
    workflowId: uuid,
    test: z.boolean(),
    seq: z.number().int().min(1),
    nodeId: z.string().max(40),
    outcome,
    message: z.string().max(RUN_TEXT_MAX).nullable(),
    /** A longer explanation the builder can open (`outcome-notes`). */
    note: OutcomeNoteSchema.optional(),
  }),
  z.object({
    kind: z.literal("finished"),
    runId: uuid,
    workflowId: uuid,
    test: z.boolean(),
    status,
    error: z.string().max(RUN_TEXT_MAX).nullable(),
  }),
]);
export type WorkflowRunMessage = z.infer<typeof WorkflowRunMessageSchema>;

/** Event ids for runs started from the dashboard, so they never collide with a real Twitch message id. */
export function dashboardEventId(source: WorkflowTestMessage["source"]): string {
  return `${source}-${crypto.randomUUID()}`;
}

/** The streamer in their own Discord server, for a test of a workflow that starts there. */
export type StreamerInDiscord = {
  server: DiscordRef;
  /** Their own Discord account, with their roles when the workflow asks for them. */
  member: DiscordMember;
  /** A channel the bot can post in, for a workflow that answers in the channel of the command. Null leaves the sample's, which isn't there. */
  channel: DiscordRef | null;
};

/** How long the member of a test is in the server, and has a Discord account. */
const TEST_DAYS = { inServer: 30, account: 365 };

type DiscordEvent = Extract<NeutralEvent, { type: `discord.${string}` }>;

/** A Discord sample as the trigger's own settings ask for it: its command, button, role or voice channel, done by the streamer. */
function discordTryIt(event: DiscordEvent, config: Record<string, unknown>, me: StreamerInDiscord | undefined, user: UserRef, now: Date): DiscordEvent {
  // Nobody did this one, so it has no member.
  if (event.type === "discord.poll_ended") return { ...event, data: { ...event.data, ...(me && { server: me.server }), ...(me?.channel && { channel: me.channel }) } };
  const chosen = (key: string, sample: string) => (typeof config[key] === "string" && config[key] ? config[key] : sample);
  const member = { ...event.data.member, ...me?.member, joinedAt: daysAgo(TEST_DAYS.inServer, now), accountCreatedAt: daysAgo(TEST_DAYS.account, now) };
  const place = { member, ...(me && { server: me.server }) };
  const channel = me?.channel ? { channel: me.channel } : {};
  switch (event.type) {
    case "discord.command_used": {
      const text = config.takesText === "optional" || config.takesText === "required" ? event.data.text : "";
      return { ...event, data: { ...event.data, ...place, ...channel, command: chosen("commandName", event.data.command), text } };
    }
    case "discord.button_clicked":
      return { ...event, data: { ...event.data, ...place, ...channel, button: chosen("buttonName", event.data.button) } };
    case "discord.role_gained":
      return { ...event, data: { ...event.data, ...place, role: { ...event.data.role, id: chosen("roleId", event.data.role.id) } } };
    case "discord.role_lost":
      return { ...event, data: { ...event.data, ...place, role: { ...event.data.role, id: chosen("roleId", event.data.role.id) } } };
    case "discord.voice_joined":
      return { ...event, data: { ...event.data, ...place, voice: { ...event.data.voice, id: chosen("voiceId", event.data.voice.id) } } };
    case "discord.voice_left":
      return { ...event, data: { ...event.data, ...place, voice: { ...event.data.voice, id: chosen("voiceId", event.data.voice.id) } } };
    case "discord.account_linked":
      return { ...event, data: { ...event.data, ...place, user } };
    case "discord.member_joined":
    case "discord.member_left":
    case "discord.rules_agreed":
    case "discord.server_boosted":
      return { ...event, data: { ...event.data, ...place } };
  }
}

/**
 * The event a "Try it" run starts from: the trigger's sample with a fresh id,
 * the streamer's own channel, and the streamer standing in for the viewer, so
 * clip and user lookups hit a real account. A chat trigger's sample says its
 * command; a redemption's sample names its reward.
 *
 * A Discord trigger also needs `streamer.discord`. Without it the sample keeps
 * a server and a member that don't exist: fine to show in a form, not to run.
 */
export function tryItEvent(
  sample: NeutralEvent,
  triggerConfig: Record<string, unknown>,
  { discord, ...streamer }: UserRef & { discord?: StreamerInDiscord },
  now: Date = new Date(),
): NeutralEvent {
  const head = { id: dashboardEventId("try_it"), broadcasterId: streamer.id, occurredAt: now.toISOString() };
  switch (sample.type) {
    case "stream.raid":
      return { ...sample, ...head, data: { ...sample.data, from: streamer } };
    case "stream.gift_sub":
      return { ...sample, ...head, data: { ...sample.data, gifter: streamer } };
    case "stream.chat_message": {
      const command = typeof triggerConfig.command === "string" && triggerConfig.command ? triggerConfig.command : sample.data.text;
      return { ...sample, ...head, data: { ...sample.data, user: streamer, text: command, ...splitChatCommand(command) } };
    }
    case "stream.redemption": {
      const rewardId = typeof triggerConfig.rewardId === "string" && triggerConfig.rewardId ? triggerConfig.rewardId : sample.data.reward.id;
      return { ...sample, ...head, data: { ...sample.data, user: streamer, reward: { ...sample.data.reward, id: rewardId } } };
    }
    case "command.used":
      return { ...sample, ...head, data: { ...sample.data, user: streamer, name: streamer.name } };
    case "discord.command_used":
    case "discord.button_clicked":
    case "discord.member_joined":
    case "discord.member_left":
    case "discord.rules_agreed":
    case "discord.server_boosted":
    case "discord.role_gained":
    case "discord.role_lost":
    case "discord.account_linked":
    case "discord.poll_ended":
    case "discord.voice_joined":
    case "discord.voice_left":
      return discordTryIt({ ...sample, ...head }, triggerConfig, discord, streamer, now);
    default:
      return "user" in sample.data && sample.data.user
        ? ({ ...sample, ...head, data: { ...sample.data, user: streamer } } as NeutralEvent)
        : { ...sample, ...head };
  }
}

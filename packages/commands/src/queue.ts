import { QUEUE_LIMITS } from "@repo/schemas/viewer-queue";
import { listChatCommands, listWorkflowCommandRows, saveChatCommand } from "@repo/supabase/queries/commands/chat-commands";
import { type QueueSettings, setQueueOpen } from "@repo/supabase/queries/commands/viewer-queue";
import type { Database } from "@repo/supabase/types/supabase";
import { templatePaths } from "@repo/workflows/variables/resolve";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { BuiltinId } from "./builtins";
import { workflowCommandName } from "./match";
import { COMMAND_LIMITS, commandToRow, defaultCommand } from "./schema";
import { type CommandValue, refuseUnreadValue } from "./values";

/** The viewer queue: how one can be set, and opening it. The Twitch bot fills it; the dashboard and the workflow engine take from it. */

/** What the text for whose turn it is can have. */
export const QUEUE_VALUES: readonly CommandValue[] = [
  { path: "event.names", label: "Who is up", sample: "@Anna, @Ben, @Chris and @Dan" },
  { path: "event.gameNames", label: "Their names in the game", sample: "AnnaPlays, Ben, Chris and DanTheMan" },
  { path: "event.waiting", label: "How many still wait", sample: "10" },
];

const known = new Set(QUEUE_VALUES.map(({ path }) => path));
const between = (max: number) => `Pick a number from 1 to ${max}.`;
const whole = (max: number) => `Pick a whole number from 1 to ${max}.`;
// .int() goes last: only a number in range hears that it has to be a whole one.
const count = (max: number) => z.number(between(max)).min(1, between(max)).max(max, between(max)).int(whole(max));

export const QueueSettingsSchema = z.object({
  players_per_game: count(QUEUE_LIMITS.playersPerGame),
  max_waiting: count(QUEUE_LIMITS.waiting),
  ask_game_name: z.boolean(),
  new_first: z.boolean(),
  subs_first: z.boolean(),
  /** "" says nothing. */
  turn_text: z
    .string()
    .trim()
    .max(QUEUE_LIMITS.turnText, `Keep it under ${QUEUE_LIMITS.turnText} characters.`)
    // Twitch reads those as a chat command, like /ban.
    .refine((text) => !/^[/.]/.test(text), "The text can't start with / or a dot.")
    .refine((text) => templatePaths(text).every((path) => known.has(path)), "There's a value in it that the queue doesn't know. Remove the red one.")
    .superRefine((text, ctx) => refuseUnreadValue(text, ctx)),
}) satisfies z.ZodType<QueueSettings>;

/** What chat types for the queue. */
export const QUEUE_COMMANDS = ["join", "leave", "queue"] as const satisfies readonly BuiltinId[];

/**
 * Opens the queue. Nobody can join without the commands, so the ones the
 * streamer never touched go on with it. One they switched off stays off, and
 * so does one whose name something else has. False when it was open already.
 */
export async function openViewerQueue(client: SupabaseClient<Database>, userId: string, onCommandsChanged: (userId: string) => unknown): Promise<boolean> {
  const [rows, workflows] = await Promise.all([listChatCommands(client, userId), listWorkflowCommandRows(client, userId)]);
  const used = new Set([...rows.flatMap((row) => row.names), ...workflows.map(workflowCommandName)]);
  const missing = QUEUE_COMMANDS.filter((id) => !rows.some((row) => row.builtin === id) && !used.has(id));
  if (missing.length > 0 && rows.length + missing.length <= COMMAND_LIMITS.commands) {
    await Promise.all(missing.map((id) => saveChatCommand(client, userId, null, commandToRow({ ...defaultCommand(id), enabled: true }))));
    await onCommandsChanged(userId);
  }
  return setQueueOpen(client, userId, true);
}

import type { ChatCommandRow, ChatCommandValues } from "@repo/supabase/queries/commands/chat-commands";
import { guidSchema } from "@repo/schemas/ids";
import { AudienceSchema, CooldownSchema } from "@repo/workflows/audience/schema";
import { commandUsed } from "@repo/workflows/catalog/command";
import { z } from "zod";
import { BUILTIN_IDS, type BuiltinId, builtinOf } from "./builtins";
import { unknownValues, valuesThatNeedTwitch } from "./values";

/** The database has the same limits (migration chat_commands). */
export const COMMAND_LIMITS = { commands: 100, names: 10, answer: 500, description: 100, roles: 50, countBy: 1000 } as const;

/** Without the "!" or "/" people type in front of it. */
export const CommandNameSchema = z
  .string()
  .trim()
  .overwrite((name) => name.replace(/^[!/]+\s*/, "").toLowerCase())
  .regex(/^[a-z0-9_]{1,30}$/, "A command is one word: letters, numbers and _. Like socials.");

/** What the bot can look up about somebody in Discord who connected their Twitch account. */
export const DISCORD_TWITCH_ROLES = ["follower", "subscriber", "vip", "moderator", "editor"] as const;
export type DiscordTwitchRole = (typeof DISCORD_TWITCH_ROLES)[number];

/** Who can use it in Discord: everyone, or anybody with one of these. The streamer always can, also with nothing picked. */
export const DiscordWhoSchema = z.object({
  everyone: z.boolean().default(true),
  /** From any of the streamer's servers: a role id exists once in all of Discord. */
  roleIds: z.array(z.string().regex(/^\d{1,20}$/)).max(COMMAND_LIMITS.roles).default([]),
  twitchRoles: z.array(z.enum(DISCORD_TWITCH_ROLES)).max(DISCORD_TWITCH_ROLES.length).default([]),
  // The same as on Twitch. For how many months, Twitch only says in chat.
  minSubTier: AudienceSchema.shape.minSubTier,
  minFollowDays: AudienceSchema.shape.minFollowDays,
});
export type DiscordWho = z.infer<typeof DiscordWhoSchema>;

/** The saved value a command adds to each time. */
export const CountsSchema = z.object({
  /** One value for the channel (deaths), or one for each viewer (points). */
  scope: z.enum(["channel", "viewer"]),
  key: z.string().regex(/^[a-z0-9_]{1,64}$/),
  by: z
    .number()
    .int()
    .min(-COMMAND_LIMITS.countBy)
    .max(COMMAND_LIMITS.countBy)
    .refine((by) => by !== 0, "Pick a number that isn't 0."),
});

/** Long enough that a chat repeating a command gets one answer. */
export const DEFAULT_COOLDOWN = { globalSeconds: 5, userSeconds: 0 };

const AnswerSchema = z
  .string()
  .trim()
  .min(1, "Type what the bot says.")
  .max(COMMAND_LIMITS.answer, `Keep it under ${COMMAND_LIMITS.answer} characters.`)
  // Twitch reads those as a chat command, like /ban.
  .refine((text) => !/^[/.]/.test(text), "An answer can't start with / or a dot.");

export const CommandSchema = z
  .object({
    /** The first one is its name, the rest also work. */
    names: z
      .array(CommandNameSchema)
      .min(1)
      .max(COMMAND_LIMITS.names, `A command can have ${COMMAND_LIMITS.names - 1} aliases.`)
      .refine((names) => new Set(names).size === names.length, "You have the same name twice."),
    builtin: z.enum(BUILTIN_IDS).nullable().default(null),
    /** Null: what a default command says by itself, and always for one that starts a workflow. */
    answer: AnswerSchema.nullable(),
    /** It starts a workflow, instead of giving an answer. */
    startsWorkflow: z.boolean().default(false),
    /** Null until one is picked, and again when that one is deleted. */
    workflowId: guidSchema.nullable().default(null),
    description: z.string().trim().max(COMMAND_LIMITS.description).default(""),
    /** One that starts a workflow has no switch of its own: `commandFromRow` gives the workflow's, and it is always saved as on. */
    enabled: z.boolean().default(true),
    onTwitch: z.boolean().default(true),
    onDiscord: z.boolean().default(true),
    twitchWho: AudienceSchema.default(AudienceSchema.parse({})),
    discordWho: DiscordWhoSchema.default(DiscordWhoSchema.parse({})),
    cooldown: CooldownSchema.default(DEFAULT_COOLDOWN),
    activeWhen: z.enum(["always", "live", "offline"]).default("always"),
    counts: CountsSchema.nullable().default(null),
  })
  .superRefine((command, ctx) => {
    const problem = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    const builtin = builtinOf(command.builtin);
    if (!command.onTwitch && !command.onDiscord) problem("onTwitch", "Pick Twitch, Discord or both.");
    if (builtin?.twitchOnly && command.onDiscord) problem("onDiscord", "This one only works on Twitch.");
    if (command.startsWorkflow && builtin) problem("workflowId", "A ready-made command can't start a workflow. Make one of your own.");
    if (command.startsWorkflow && command.enabled && !command.workflowId) problem("workflowId", "Pick the workflow it starts.");
    if (command.startsWorkflow && command.answer !== null) problem("answer", "One that starts a workflow gives no answer. Let the workflow say it.");
    if (!command.startsWorkflow && command.workflowId) problem("workflowId", "This command only gives an answer.");
    if (command.answer === null && !command.startsWorkflow && !builtin?.answer && !builtin?.fixedAnswer) problem("answer", "Type what the bot says.");
    const [unknown] = unknownValues(command.answer ?? "", builtin?.values ?? []);
    if (unknown) problem("answer", `"${unknown}" isn't a value the bot knows here.`);
  });

export type CommandInput = z.input<typeof CommandSchema>;
export type CommandSettings = z.output<typeof CommandSchema>;

/** The workflow a command starts, as it is now. It does nothing while that is off, or starts with something else. */
export type StartedWorkflow = { name: string; state: "on" | "off" | "other_trigger" };

export type Command = CommandSettings & { id: string; workflow: StartedWorkflow | null };

function startedWorkflow({ workflow }: ChatCommandRow): StartedWorkflow | null {
  if (!workflow) return null;
  if (workflow.triggerType !== commandUsed.type) return { name: workflow.name, state: "other_trigger" };
  return { name: workflow.name, state: workflow.enabled ? "on" : "off" };
}

/** A saved command, or null when its settings don't fit any more: it does nothing then, rather than let the wrong people in. */
export function commandFromRow(row: ChatCommandRow): Command | null {
  const workflow = startedWorkflow(row);
  const parsed = CommandSchema.safeParse({
    names: row.names,
    builtin: row.builtin,
    answer: row.answer,
    description: row.description,
    startsWorkflow: row.starts_workflow,
    workflowId: row.workflow_id,
    // Off too when its workflow is deleted, or starts with something else.
    enabled: row.starts_workflow ? workflow?.state === "on" : row.enabled,
    onTwitch: row.on_twitch,
    onDiscord: row.on_discord,
    twitchWho: row.twitch_who,
    discordWho: row.discord_who,
    cooldown: Object.keys(row.cooldown as object).length > 0 ? row.cooldown : undefined,
    activeWhen: row.active_when,
    counts: row.counts,
  });
  return parsed.success ? { ...parsed.data, id: row.id, workflow } : null;
}

export const commandsFromRows = (rows: readonly ChatCommandRow[]): Command[] => rows.flatMap((row) => commandFromRow(row) ?? []);

export function commandToRow(command: CommandSettings): ChatCommandValues {
  return {
    names: command.names,
    builtin: command.builtin,
    answer: command.answer,
    starts_workflow: command.startsWorkflow,
    workflow_id: command.workflowId,
    description: command.description,
    enabled: command.enabled,
    on_twitch: command.onTwitch,
    on_discord: command.onDiscord,
    twitch_who: command.twitchWho,
    discord_who: command.discordWho,
    cooldown: command.cooldown,
    active_when: command.activeWhen,
    counts: command.counts,
  };
}

/** Who can use a new command that isn't made in the command window. In Discord a moderator is one on Twitch. */
export function whoFor(who: "everyone" | "moderator"): Pick<CommandSettings, "twitchWho" | "discordWho"> {
  const everyone = who === "everyone";
  return {
    twitchWho: AudienceSchema.parse({ roles: [who] }),
    discordWho: DiscordWhoSchema.parse({ everyone, twitchRoles: everyone ? [] : [who] }),
  };
}

/** A default command as it is before the streamer changes anything: off. */
export function defaultCommand(id: BuiltinId): CommandSettings {
  const builtin = builtinOf(id)!;
  return {
    names: [builtin.name],
    builtin: id,
    answer: null,
    startsWorkflow: false,
    workflowId: null,
    description: "",
    enabled: false,
    onTwitch: true,
    onDiscord: builtin.startsInDiscord ?? false,
    ...whoFor(builtin.who === "everyone" ? "everyone" : "moderator"),
    cooldown: DEFAULT_COOLDOWN,
    activeWhen: "always",
    counts: null,
  };
}

type Answers = Pick<CommandSettings, "builtin" | "answer" | "counts">;

/** What a command says, before the values are filled in. "" for one that picks its own words. */
export const answerOf = (command: Pick<Answers, "builtin" | "answer">): string => command.answer ?? builtinOf(command.builtin)?.answer ?? "";

/**
 * Why somebody in Discord has to connect their Twitch account to use this:
 * the names of what the bot can't know without it. Empty when nobody has to.
 * Worked out from the command each time, so it can't get out of date.
 */
export function needsLinkFor(command: Answers): string[] {
  const reasons = valuesThatNeedTwitch(answerOf(command));
  return command.counts?.scope === "viewer" && !reasons.includes("a saved value per viewer") ? [...reasons, "a saved value per viewer"] : reasons;
}

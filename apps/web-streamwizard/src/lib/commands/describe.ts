import { builtinOf } from "@repo/commands/builtins";
import type { CommandSettings } from "@repo/commands/schema";
import { COMMAND_VALUES, type CommandValue } from "@repo/commands/values";
import { type Audience, AUDIENCE_ROLE_LABELS, type Cooldown } from "@repo/workflows/audience/schema";
import { valueName } from "@repo/workflows/catalog/state";
import type { KnownValues } from "@repo/workflows/definition/saved-values";
import { stateKeyOf } from "@repo/workflows/variables/state-paths";
import { parseTemplate } from "@/components/shared/fields/template-segments";

// What a command does, in words for the list and the window.

export function whoOnTwitch({ twitchWho: { roles } }: Pick<CommandSettings, "twitchWho">): string {
  if (roles.includes("everyone")) return "Everyone";
  const others = roles.filter((role) => role !== "broadcaster");
  return others.length > 0 ? others.map((role) => AUDIENCE_ROLE_LABELS[role]).join(", ") : "Only you";
}

export function whoInDiscord({ discordWho: { everyone, roleIds, twitchRoles } }: Pick<CommandSettings, "discordWho">): string {
  if (everyone) return "Everyone";
  const parts = twitchRoles.map((role) => AUDIENCE_ROLE_LABELS[role]);
  if (roleIds.length > 0) parts.push(roleIds.length === 1 ? "1 Discord role" : `${roleIds.length} Discord roles`);
  return parts.length > 0 ? parts.join(", ") : "Only you";
}

/** Who can use it, in one line. Named per platform only when they differ. */
export function whoText(command: CommandSettings, hasDiscord: boolean): string {
  const inDiscord = hasDiscord && command.onDiscord;
  if (!inDiscord) return whoOnTwitch(command);
  if (!command.onTwitch) return whoInDiscord(command);
  const [twitch, discord] = [whoOnTwitch(command), whoInDiscord(command)];
  return twitch === discord ? twitch : `Twitch: ${twitch}. Discord: ${discord}`;
}

export type CommandType = "Message" | "Workflow";
export const commandType = ({ startsWorkflow }: Pick<CommandSettings, "startsWorkflow">): CommandType => (startsWorkflow ? "Workflow" : "Message");

/** Where it works: "Twitch, Discord". */
export const platformsText = (twitch: boolean, discord: boolean): string => [twitch && "Twitch", discord && "Discord"].filter(Boolean).join(", ");

/** How people type a command. The "!" is for Twitch chat; Discord has only the "/". */
export const shownName = ({ names, onTwitch }: Pick<CommandSettings, "names" | "onTwitch">): string => `${onTwitch ? "!" : "/"}${names[0]}`;

/** A name as it is being typed, the way chat will use it. */
export const typedName = (name: string): string => name.trim().replace(/^[!/]+\s*/, "").toLowerCase();

// How each option in the window is set, in a few words.

export const WHEN_LABELS: Record<CommandSettings["activeWhen"], string> = {
  always: "Always",
  live: "Only while you're live",
  offline: "Only while you're offline",
};

/** "30 seconds", "5 minutes", "1 hour". */
export function secondsText(seconds: number): string {
  const [count, unit] = seconds > 0 && seconds % 3600 === 0 ? [seconds / 3600, "hour"] : seconds > 0 && seconds % 60 === 0 ? [seconds / 60, "minute"] : [seconds, "second"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

export function cooldownText({ globalSeconds, userSeconds }: Cooldown): string {
  // The longer one for everyone makes the one per viewer do nothing.
  if (userSeconds > globalSeconds) return `${globalSeconds > 0 ? `${secondsText(globalSeconds)}, ` : ""}${secondsText(userSeconds)} per viewer`;
  return globalSeconds > 0 ? secondsText(globalSeconds) : "None";
}

export const aliasesText = (aliases: readonly string[]): string => aliases.map((name) => `!${name}`).join(", ") || "None";

export function peopleText({ allowUsers, blockUsers }: Audience): string {
  const parts = [allowUsers.length > 0 && `${allowUsers.length} allowed`, blockUsers.length > 0 && `${blockUsers.length} blocked`];
  return parts.filter(Boolean).join(", ") || "Nobody";
}

export const sharedChatText = ({ allowSharedChat }: Audience): string => (allowSharedChat ? "All channels" : "Only yours");

/** A value the "@" list offers. `source` is its heading. */
export type OfferedValue = { path: string; label: string; source: string };

export const offeredChannelValues = (channel: KnownValues["channel"]): OfferedValue[] =>
  channel.map(({ key }) => ({ path: `state.${key}`, label: valueName(key), source: "Your saved values" }));

/** What an answer can have: what the bot knows, what this default command knows on top, and the saved values. */
export function offeredValues(builtin: CommandSettings["builtin"], values: KnownValues): OfferedValue[] {
  const own = (builtinOf(builtin)?.values ?? []).map(({ path, label }) => ({ path, label, source: "This command" }));
  const always = COMMAND_VALUES.map(({ path, label }) => ({ path, label, source: "Always" }));
  const viewer = values.viewer.map(({ key, label }) => ({ path: `viewer.${key}`, label: label || valueName(key), source: "Saved values of who uses it" }));
  return [...own, ...always, ...offeredChannelValues(values.channel), ...viewer];
}

/** An answer with example values in it, for "Looks like this". */
export const exampleOf = (answer: string, builtin: CommandSettings["builtin"]): string => withSamples(answer, [...COMMAND_VALUES, ...(builtinOf(builtin)?.values ?? [])]);

/** What is typed in a number field. */
export const numberIn = (typed: string): number => (typed.trim() === "" ? Number.NaN : Number(typed));

/** A text with the example of each of these values in it. */
export function withSamples(text: string, values: readonly CommandValue[]): string {
  const samples = new Map(values.map(({ path, sample }) => [path, sample]));
  return parseTemplate(text)
    .map((segment) => {
      if (segment.type === "text") return segment.text;
      return samples.get(segment.path) ?? (stateKeyOf(segment.path) ? "12" : segment.fallback);
    })
    .join("");
}

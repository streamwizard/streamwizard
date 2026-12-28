import { builtinOf } from "@repo/commands/builtins";
import type { CommandSettings, DiscordTwitchRole } from "@repo/commands/schema";
import { COMMAND_VALUES } from "@repo/commands/values";
import { AUDIENCE_ROLE_LABELS } from "@repo/workflows/audience/schema";
import { valueName } from "@repo/workflows/catalog/state";
import type { KnownValues } from "@repo/workflows/definition/saved-values";
import { stateKeyOf } from "@repo/workflows/variables/state-paths";
import { parseTemplate } from "@/components/shared/fields/template-segments";

// What a command does, in words for the list and the window.

export const DISCORD_ROLE_LABELS: Record<DiscordTwitchRole, string> = {
  follower: "Followers",
  subscriber: "Subscribers",
  vip: "VIPs",
  moderator: "Moderators",
};

function whoOnTwitch({ twitchWho: { roles } }: CommandSettings): string {
  if (roles.includes("everyone")) return "Everyone";
  const others = roles.filter((role) => role !== "broadcaster");
  return others.length > 0 ? others.map((role) => AUDIENCE_ROLE_LABELS[role]).join(", ") : "Only you";
}

function whoInDiscord({ discordWho: { everyone, roleIds, twitchRoles } }: CommandSettings): string {
  if (everyone) return "Everyone";
  const parts = twitchRoles.map((role) => DISCORD_ROLE_LABELS[role]);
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

/** A value the "@" list offers. `source` is its heading. */
export type OfferedValue = { path: string; label: string; source: string };

/** What an answer can have: what the bot knows, what this default command knows on top, and the saved values. */
export function offeredValues(builtin: CommandSettings["builtin"], values: KnownValues): OfferedValue[] {
  const own = (builtinOf(builtin)?.values ?? []).map(({ path, label }) => ({ path, label, source: "This command" }));
  const always = COMMAND_VALUES.map(({ path, label, needsTwitchAccount }) => ({ path, label, source: needsTwitchAccount ? "About who uses it, on Twitch" : "Always" }));
  const channel = values.channel.map(({ key }) => ({ path: `state.${key}`, label: valueName(key), source: "Your saved values" }));
  const viewer = values.viewer.map(({ key, label }) => ({ path: `viewer.${key}`, label: label || valueName(key), source: "Saved values of who uses it" }));
  return [...own, ...always, ...channel, ...viewer];
}

/** An answer with example values in it, for "Looks like this". */
export function exampleOf(answer: string, builtin: CommandSettings["builtin"]): string {
  const samples = new Map([...COMMAND_VALUES, ...(builtinOf(builtin)?.values ?? [])].map(({ path, sample }) => [path, sample]));
  return parseTemplate(answer)
    .map((segment) => {
      if (segment.type === "text") return segment.text;
      return samples.get(segment.path) ?? (stateKeyOf(segment.path) ? "12" : segment.fallback);
    })
    .join("");
}

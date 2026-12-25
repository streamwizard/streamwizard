import type { RoleOption } from "@/lib/discord/picker-options";

/** What somebody can do with a role that is picked for the team, as the end of "everybody who has it can". */
const OPENS = {
  tickets: "read your tickets",
  voice: "manage every member's voice channel",
} as const;

export type TeamOf = keyof typeof OPENS;

/**
 * For the roles of a team: says which ones the bot gives to people by itself.
 * It stays a choice, because a role for your Twitch mods is often the right one.
 */
export function givenRoleWarnings(
  { picked, of }: { picked: readonly string[]; of: TeamOf },
  { roles, given }: { roles: readonly Pick<RoleOption, "value" | "label">[]; given: readonly string[] },
): string[] {
  return roles
    .filter(({ value }) => picked.includes(value) && given.includes(value))
    .map(({ label }) => `The bot gives ${label} to people by itself. With that role picked here, everybody who has it can ${OPENS[of]}, and the bot doesn't give it to anybody new.`);
}

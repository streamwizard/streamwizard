import type { DiscordTwitchRole, DiscordWho } from "@repo/commands/schema";
import type { DiscordServerChoices } from "@/lib/workflows/discord-choices";

/** Picks or drops one. Everyone and the rest never go together, like on Twitch. */
export function toggleListed<K extends "roleIds" | "twitchRoles">(now: DiscordWho, list: K, item: DiscordWho[K][number], on: boolean): DiscordWho {
  const rest = (now[list] as (typeof item)[]).filter((other) => other !== item);
  return { ...now, everyone: false, [list]: on ? [...rest, item] : rest };
}

export const toggleDiscordWho = (now: DiscordWho, role: "everyone" | DiscordTwitchRole, on: boolean): DiscordWho =>
  role === "everyone" ? { ...now, everyone: on, roleIds: [], twitchRoles: [] } : toggleListed(now, "twitchRoles", role, on);

type ServerRole = { id: string; name: string; color: string | null; server: string };

/** The roles of all their servers, what went wrong, and what to call one that isn't among them. */
export function rolesOf(servers: readonly DiscordServerChoices[]): { roles: ServerRole[]; problems: string[]; unknown: string } {
  const problems = servers.flatMap(({ name, problem }) => (problem ? [`${name}: ${problem}`] : []));
  return {
    roles: servers.flatMap((server) => server.roles.map(({ id, name, color }) => ({ id, name, color, server: server.name }))),
    problems,
    // Only gone for sure when every server gave its list.
    unknown: problems.length > 0 ? "A role we can't see now" : "Deleted role",
  };
}

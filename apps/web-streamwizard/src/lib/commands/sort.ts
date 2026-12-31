import type { CommandSettings } from "@repo/commands/schema";
import type { AudienceRole } from "@repo/workflows/audience/schema";
import { platformsText } from "./describe";
import { isIncomplete } from "./draft";
import { entryType, type TableEntry } from "./table";

export type SortColumn = "name" | "type" | "uses" | "who" | "platforms" | "status";
export type Sort = { by: SortColumn; isReversed: boolean };

export const BY_NAME: Sort = { by: "name", isReversed: false };

/** From most people to fewest. */
const LEVELS: Record<AudienceRole, number> = {
  everyone: 0,
  follower: 1,
  subscriber: 2,
  founder: 3,
  vip: 4,
  artist: 5,
  moderator: 6,
  lead_moderator: 7,
  editor: 8,
  broadcaster: 9,
};

/** Who can use it, as a number: of several roles the one with most people counts. */
function levelOf({ onTwitch, twitchWho, discordWho }: CommandSettings): number {
  if (!onTwitch && discordWho.everyone) return LEVELS.everyone;
  const roles = onTwitch ? twitchWho.roles : discordWho.twitchRoles;
  // Only Discord roles: we don't know how many people have those.
  if (!onTwitch && roles.length === 0 && discordWho.roleIds.length > 0) return LEVELS.moderator;
  return Math.min(LEVELS.broadcaster, ...roles.map((role) => LEVELS[role]));
}

/** What a column sorts by. Null when a row has nothing there. */
function valueOf(entry: TableEntry, by: SortColumn): string | number | null {
  if (by === "name") return entry.name.replace(/^[!/]/, "");
  if (by === "type") return entryType(entry);
  if (entry.kind === "workflow") {
    const { platform, enabled } = entry.workflow;
    if (by === "platforms") return platformsText(platform === "twitch", platform === "discord");
    return by === "status" ? Number(!enabled) : null;
  }
  if (entry.kind !== "command") return null;
  const { command, workflow, uses } = entry.item;
  if (by === "uses") return uses ? -uses.year : null;
  if (by === "who") return levelOf(command);
  if (by === "platforms") return platformsText(command.onTwitch, command.onDiscord);
  return isIncomplete(command, workflow) ? null : Number(!command.enabled);
}

const compare = (a: string | number, b: string | number): number => (typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b)));
const needsYou = ({ kind }: TableEntry): number => Number(kind === "broken" || kind === "unnamed");

/**
 * The rows by one column: names from A to Z, the most used first, everyone
 * before mods, on before off. What needs the streamer is always on top, and a
 * row with nothing in that column always last. Equal ones are by name.
 */
export function sortEntries(entries: readonly TableEntry[], { by, isReversed }: Sort): TableEntry[] {
  const byName = (a: TableEntry, b: TableEntry) => compare(valueOf(a, "name") ?? "", valueOf(b, "name") ?? "");
  return entries.toSorted((a, b) => {
    const [first, second] = [valueOf(a, by), valueOf(b, by)];
    const missing = Number(first === null) - Number(second === null);
    const order = first === null || second === null ? 0 : compare(first, second);
    return needsYou(b) - needsYou(a) || missing || (isReversed ? -order : order) || byName(a, b);
  });
}

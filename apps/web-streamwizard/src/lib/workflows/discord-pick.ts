import type { DiscordServerChoices } from "@/lib/workflows/discord-choices";
import type { PickerOption } from "@/components/shared/fields/option-picker";

/**
 * What the Discord channel, forum, voice channel and role pickers list, and what they say about the
 * one a step holds. A saved id is never dropped: it can be hidden from the bot
 * for a moment, or Discord just didn't answer.
 */

export type DiscordPickKind = "channel" | "forum" | "voice channel" | "role";

type Choice = { id: string; name: string; category?: string | null; color?: string | null; notAllowed?: string | null };

const LISTS = { channel: "channels", forum: "forums", "voice channel": "voices", role: "roles" } as const satisfies Record<DiscordPickKind, keyof DiscordServerChoices>;
const choicesIn = (kind: DiscordPickKind, server: DiscordServerChoices): readonly Choice[] => server[LISTS[kind]];

export interface DiscordPickInput {
  kind: DiscordPickKind;
  servers: readonly DiscordServerChoices[];
  /** Only roles the bot may give and take. */
  assignable?: boolean;
}

/** The options, under the name of their server when there are more, else under Discord's own categories. */
export function pickOptions({ kind, servers, assignable }: DiscordPickInput): PickerOption[] {
  const byServer = servers.length > 1;
  return servers.flatMap((server) =>
    choicesIn(kind, server).map((choice) => ({
      value: choice.id,
      label: choice.name,
      group: byServer ? server.name : (choice.category ?? undefined),
      detail: byServer ? (choice.category ?? undefined) : undefined,
      color: choice.color ?? undefined,
      disabledReason: (assignable && choice.notAllowed) || undefined,
    })),
  );
}

export interface SavedPick {
  /** What the closed picker shows for it. Null when it's in the list. */
  label: string | null;
  /** What there is to say about it. Null when that's nothing. */
  notice: string | null;
  /** Whether the notice is a problem to solve. False while we can't tell. */
  wrong: boolean;
}

const GONE: Record<DiscordPickKind, string> = {
  channel: "The bot can't find this channel: it's deleted, or hidden from the bot. It stays set until you pick another one.",
  forum: "The bot can't find this forum: it's deleted, or hidden from the bot. It stays set until you pick another one.",
  "voice channel": "The bot can't find this voice channel: it's deleted, or hidden from the bot. It stays set until you pick another one.",
  role: "The bot can't find this role, so it's deleted. It stays set until you pick another one.",
};

const FINE: SavedPick = { label: null, notice: null, wrong: false };

/** What the picker says about the channel, forum, voice channel or role a step holds. */
export function savedPick(id: string, { kind, servers, assignable }: DiscordPickInput): SavedPick {
  if (id === "") return FINE;
  const found = servers.flatMap((server) => choicesIn(kind, server)).find((choice) => choice.id === id);
  if (found) return assignable && found.notAllowed ? { label: null, notice: found.notAllowed, wrong: true } : FINE;
  if (servers.some((server) => server.problem !== null))
    return { label: `Your saved ${kind}`, notice: `The ${kind} you picked is still set.`, wrong: false };
  // The bot sees every role, so one that is missing is gone.
  return { label: kind === "role" ? "Deleted role" : `Hidden or deleted ${kind}`, notice: GONE[kind], wrong: true };
}

/** Why a server's channels or roles aren't in the list, a sentence per server. */
export function unreadServers({ servers }: DiscordPickInput): string[] {
  return servers.flatMap(({ name, problem }) => (problem === null ? [] : [servers.length > 1 ? `${name}: ${problem}` : problem]));
}

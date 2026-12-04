// The Wizard's memory of the players he met. After each visit the brain adds
// a journal entry per player (what they wanted, how they treated him, what he
// gave, how he left feeling); entries are never rewritten, so the journal only
// grows. Code keeps the exact facts next to it: how often they met, the name
// they asked for, hits, attacks, food. The next time he deals with that player
// all of it goes into the prompt, the newest entries that fit. Stored per
// server and player (notes-store.ts); this file is the part with no database.

/** What he remembers of one player. */
export interface WizardNote {
  /** His journal on them, oldest first: one entry per visit, never rewritten (the newest MAX_READ_ENTRIES). */
  entries: WizardEntry[];
  /** Visits in which he dealt with this player. */
  meetings: number;
  /** When the last of those ended (ms since the epoch). */
  lastSeenAt: number | null;
  /** The name they asked him to call them; null: none. Kept by code, not rewritten by the brain. */
  callName: string | null;
  /** Exact totals over all visits, counted by code: hits on him, his attacks on them, pieces of food he gave them. */
  hits: number;
  attacks: number;
  food: number;
  slew: number;
  spared: number;
}

/** One journal entry: what he wrote after a visit, and when. */
export interface WizardEntry {
  text: string;
  at: number;
}

/** What one visit adds to a player's tally. */
export interface WizardTally {
  hits: number;
  attacks: number;
  food: number;
  /** Times they killed him, and times they spared his life when he begged. */
  slew: number;
  spared: number;
}

export interface WizardNotesStore {
  read(serverId: string, playerUuid: string): Promise<WizardNote | null>;
  write(
    serverId: string,
    player: { uuid: string; name: string },
    note: { entry: string; meetings: number; seenAt: number; callName: string | null } & WizardTally,
  ): Promise<void>;
}

/** Longest journal entry for one visit (characters). */
export const MAX_ENTRY = 800;
/** Newest entries read per player. */
export const MAX_READ_ENTRIES = 20;
/** Most of his journal on one player that goes into a prompt (characters): the newest entries that fit. */
export const MAX_MEMORY = 3500;
/** Players he takes notes on in one visit, at most. */
export const MAX_NOTED_PLAYERS = 6;

const DAY_MS = 24 * 60 * 60 * 1000;

/** "earlier today", "yesterday", "5 days ago", "3 weeks ago", "4 months ago". */
export function ago(then: number, now: number): string {
  const days = Math.floor((now - then) / DAY_MS);
  if (days < 1) return "earlier today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  return `${Math.floor(days / 30)} months ago`;
}

const times = (n: number) => (n === 1 ? "once" : `${n} times`);

/** The exact tally, in words; empty when there is nothing to count. */
function tallyText(note: WizardNote): string {
  const parts = [
    note.hits > 0 && `they hit you ${times(note.hits)}`,
    note.attacks > 0 && `you attacked them ${times(note.attacks)}`,
    note.food > 0 && `you gave them ${note.food} food`,
    note.slew > 0 && `they KILLED you ${times(note.slew)}`,
    note.spared > 0 && `they spared your life ${times(note.spared)}`,
  ].filter(Boolean);
  return parts.length ? ` Exact tally over all visits: ${parts.join("; ")}.` : "";
}

/** The newest entries that fit in `budget` characters, oldest first, each with when; and whether older ones were left out. */
export function journalText(entries: WizardEntry[], now: number, budget = MAX_MEMORY): string {
  const shown: string[] = [];
  let used = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const line = `[${ago(entries[i]!.at, now)}] ${entries[i]!.text}`;
    if (shown.length && used + line.length > budget) break;
    shown.unshift(line);
    used += line.length + 1;
  }
  const older = shown.length < entries.length ? "(older entries not shown) " : "";
  return `${older}${shown.join(" ")}`;
}

/** What he recalls of a player as he meets them, for the prompt. */
export function memoryText(note: WizardNote | null, now: number): string {
  const name = note?.callName ? ` They asked you to call them ${note.callName}: do.` : "";
  if (!note || (note.meetings === 0 && !note.entries.length)) return `You have never met them before.${name}`;
  const last = note.lastSeenAt === null ? "" : `, last ${ago(note.lastSeenAt, now)}`;
  const journal = note.entries.length ? journalText(note.entries, now) : "(you wrote nothing yet)";
  return `You met them ${times(note.meetings)} before${last}.${name}${tallyText(note)} Your journal, oldest first: ${journal}`;
}

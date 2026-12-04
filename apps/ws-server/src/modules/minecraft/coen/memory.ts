// AI Coen's memory. He is one character living in several villages, so there is one memory for all of them: per
// server and player the exact facts code counts (meetings, how often they killed him, whether they claimed to be the
// real Coen) and a journal the brain adds one entry to after every talk. Entries are never rewritten. Entries about
// players who are not around are his gossip. This file has no database in it (memory-store.ts does).

/** What he remembers of one player. */
export interface CoenMemory {
  meetings: number;
  /** Times this player killed a Coen. */
  kills: number;
  claimsCoen: boolean;
  lastSeenAt: number | null;
  /** His notes on them, oldest first (the newest MAX_READ_ENTRIES). */
  entries: CoenEntry[];
}

export interface CoenEntry {
  text: string;
  at: number;
  village: string | null;
}

/** A note about somebody else, to pass on. */
export interface CoenGossip extends CoenEntry {
  name: string;
}

export interface CoenMemoryStore {
  read(serverId: string, playerUuid: string): Promise<CoenMemory | null>;
  /** The newest notes about players other than these. */
  gossip(serverId: string, exceptUuids: string[], limit: number): Promise<CoenGossip[]>;
  /** After a talk: one more meeting, and his note on it (none when nothing worth noting happened). */
  write(serverId: string, player: { uuid: string; name: string }, note: { entry: string; village: string | null; claimsCoen: boolean; seenAt: number }): Promise<void>;
  /** This player killed him. */
  killed(serverId: string, player: { uuid: string; name: string }): Promise<void>;
}

/** Longest note on one player for one talk (characters). */
export const MAX_ENTRY = 600;
/** Newest notes read per player. */
export const MAX_READ_ENTRIES = 12;
/** Most of his notes on one player that go into a prompt (characters): the newest that fit. */
export const MAX_MEMORY = 1800;
/** Notes about others he can pass on. */
export const MAX_GOSSIP_ENTRIES = 10;
export const MAX_GOSSIP = 1800;
/** Players he makes a note on after one talk, at most. */
export const MAX_NOTED_PLAYERS = 6;

/** "3 days ago", for a note's age. */
export function ago(at: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 2) return "just now";
  if (minutes < 90) return `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `${hours} hours ago`;
  return `${Math.round(hours / 24)} days ago`;
}

const plain = (text: string, max: number) => text.replace(/[<>]/g, "").replace(/\s+/g, " ").trim().slice(0, max);

function noteLine(entry: CoenEntry, now: number): string {
  return `- (${ago(entry.at, now)}${entry.village ? `, ${plain(entry.village, 64)}` : ""}) ${plain(entry.text, MAX_ENTRY)}`;
}

/** What he remembers of a player, as it goes into the prompt; empty for someone he never met. */
export function memoryText(memory: CoenMemory | null, now: number): string {
  if (!memory) return "";
  const facts: string[] = [];
  if (memory.meetings > 0) facts.push(`You talked with them ${memory.meetings} time${memory.meetings === 1 ? "" : "s"} before${memory.lastSeenAt ? `, last ${ago(memory.lastSeenAt, now)}` : ""}.`);
  if (memory.kills > 0) facts.push(`They KILLED you ${memory.kills} time${memory.kills === 1 ? "" : "s"}.`);
  if (memory.claimsCoen) facts.push("They claimed to be the real Coen: this is the fake Coen.");
  // The newest notes that fit, shown oldest first
  const lines: string[] = [];
  let used = 0;
  for (const entry of [...memory.entries].reverse()) {
    const line = noteLine(entry, now);
    if (used + line.length > MAX_MEMORY) break;
    lines.unshift(line);
    used += line.length;
  }
  return [...facts, ...(lines.length ? ["Your notes on them:", ...lines] : [])].join("\n");
}

/** Notes about players who are not here, as it goes into the prompt. */
export function gossipText(gossip: CoenGossip[], now: number): string {
  const lines: string[] = [];
  let used = 0;
  for (const entry of gossip) {
    const line = `- About ${plain(entry.name, 16)} ${noteLine(entry, now).slice(2)}`;
    if (used + line.length > MAX_GOSSIP) break;
    lines.push(line);
    used += line.length;
  }
  return lines.join("\n");
}

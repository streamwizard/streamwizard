import { Routes, type Guild, type RESTGetAPIGuildMembersResult } from "discord.js";
import { noteWhoWaits } from "./rules-screen";

export interface MemberList {
  /** Just before Discord was asked: somebody who joined after this isn't missing from the list. */
  askedAt: Date;
  /** Without who has left since. */
  readonly memberIds: string[];
}

interface Reading {
  list: Promise<MemberList>;
  /** Who left after Discord was asked. They may be on the list, or not. */
  left: Set<string>;
}

/** The most Discord gives in one answer. */
const PAGE = 1000;
/** Features that need the list around the same time get the same one. */
const SHARED_MS = 30_000;
const readings = new WeakMap<Guild, Reading>();

/** Whoever isn't on the list loses their roles, so one that looks too short isn't used. People come and go while it is read. */
function assertWhole(guild: Guild, count: number, hasBot: boolean): void {
  const expected = Math.floor(guild.memberCount * 0.9) - 10;
  if (!hasBot || count < expected) throw new Error(`Discord's member list isn't complete: ${count} of ${guild.memberCount}`);
}

/**
 * Everybody in a server, a page at a time, with the ids going up. Throws when a
 * part couldn't be read, and at the end when it can't have been everybody. Not
 * guild.members.fetch(): that keeps every member of a big server in memory,
 * sends them over the connection that also brings the bot's events, and takes a
 * part of the list for all of it.
 */
export async function* memberPages(guild: Guild): AsyncGenerator<RESTGetAPIGuildMembersResult> {
  let count = 0;
  let hasBot = false;
  for (let after = "0"; ; ) {
    const page = (await guild.client.rest.get(Routes.guildMembers(guild.id), {
      query: new URLSearchParams({ limit: String(PAGE), after }),
    })) as RESTGetAPIGuildMembersResult;
    if (page.length === 0) return assertWhole(guild, count, hasBot);
    for (const { user } of page) {
      if (user.id === guild.client.user.id) hasBot = true;
      if (BigInt(user.id) > BigInt(after)) after = user.id;
    }
    count += page.length;
    noteWhoWaits(guild, page);
    yield page;
  }
}

async function readIds(guild: Guild): Promise<Set<string>> {
  const ids = new Set<string>();
  for await (const page of memberPages(guild)) for (const { user } of page) ids.add(user.id);
  return ids;
}

/** Everybody in a server. Throws when any part of the list couldn't be read. */
export function readMemberList(guild: Guild): Promise<MemberList> {
  const known = readings.get(guild);
  if (known) return known.list;

  const askedAt = new Date();
  const left = new Set<string>();
  const list = readIds(guild).then(
    (ids): MemberList => ({
      askedAt,
      get memberIds() {
        return [...ids].filter((id) => !left.has(id));
      },
    }),
  );
  const reading = { list, left };
  readings.set(guild, reading);
  const forget = () => {
    if (readings.get(guild) === reading) readings.delete(guild);
  };
  list.then(() => setTimeout(forget, SHARED_MS).unref(), forget);
  return list;
}

/** Discord's clock and ours differ a little. */
const CLOCKS_MS = 10_000;

/** Everybody on the list, and who joined while it was read: they are in the server too. */
export async function readEverybody(guild: Guild): Promise<MemberList> {
  const { memberIds, askedAt } = await readMemberList(guild);
  const justJoined = guild.members.cache.filter(({ joinedTimestamp }) => (joinedTimestamp ?? 0) >= askedAt.getTime() - CLOCKS_MS);
  return { memberIds: [...memberIds, ...justJoined.keys()], askedAt };
}

/** Somebody left. Call it before anything else is done about it. */
export const leftDuringReading = (guild: Guild, discordUserId: string): void => void readings.get(guild)?.left.add(discordUserId);

/** After a gap in Discord's events the list from before says nothing about who left. */
export const dropMemberList = (guild: Guild): boolean => readings.delete(guild);

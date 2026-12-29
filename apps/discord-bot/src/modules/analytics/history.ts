import {
  type AnyThreadChannel,
  ChannelType,
  type Client,
  DiscordAPIError,
  type Guild,
  type GuildBasedChannel,
  type Message,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  SnowflakeUtil,
} from "discord.js";
import { supabase } from "@repo/supabase";
import { DISCORD_ACTIVITY_EVENT } from "@repo/schemas/discord-live";
import {
  addDiscordHistory,
  type DiscordHistory,
  type HistoryQuarter,
  listOpenDiscordHistory,
  openDiscordHistory,
  updateDiscordHistory,
} from "@repo/supabase/queries/discord/servers/analytics-history";
import { listActiveServerIds } from "@repo/supabase/queries/discord/servers/servers";
import { startWorkLoop, type WorkLoop } from "@repo/work-loop";
import { readServerAccess } from "@/modules/servers/access";
import { tellDashboard } from "@/modules/servers/dashboard-signal";
import { createHistoryCounter, type HistoryCounter } from "./history-count";
import { reportAnalyticsError } from "./report";
import { countedUnder, countsHere } from "./where";

// Reads the 30 days before the counting started, once per server, so its page
// is full on the first day. Each channel is saved when it is done: a restart of
// the bot goes on with the next one.

const LOOK_MS = 60_000;
/** Discord gives no more at once. */
const PAGE = 100;
/** At the same time: a big server may not hold up a small one, and the bot has other things to ask Discord. */
const SERVERS_AT_ONCE = 3;
const STOP_MS = 2_500;

/** The channel is gone, or the bot may not read it: there is nothing to come back for. */
const CLOSED: ReadonlySet<number | string> = new Set([
  RESTJSONErrorCodes.UnknownChannel,
  RESTJSONErrorCodes.MissingAccess,
  RESTJSONErrorCodes.MissingPermissions,
]);

interface Span {
  from: number;
  until: number;
}

/** The one way we ask for them. The types of discord.js differ per kind of channel. */
interface Messages {
  fetch(options: { limit: number; before: string; cache: false }): Promise<ReadonlyMap<string, Message>>;
}

/** A channel or a thread. */
interface Place {
  isThread: boolean;
  messages: Messages;
}

/** Every message of the span in one channel or thread, from the newest back. */
async function readMessages({ messages, isThread }: Place, { from, until }: Span, counter: HistoryCounter, signal: AbortSignal): Promise<void> {
  let before = String(SnowflakeUtil.generate({ timestamp: until }));
  for (;;) {
    signal.throwIfAborted();
    const page = [...(await messages.fetch({ limit: PAGE, before, cache: false })).values()];
    for (const message of page) if (message.createdTimestamp >= from) counter.add(message, isThread);
    const oldest = page.at(-1);
    if (page.length < PAGE || !oldest || oldest.createdTimestamp < from) return;
    before = oldest.id;
  }
}

/** The public threads of a channel that were still open in the span. Private ones never count. */
async function threadsOf(channel: GuildBasedChannel, active: readonly AnyThreadChannel[], from: number, signal: AbortSignal): Promise<AnyThreadChannel[]> {
  if (!("threads" in channel)) return [];
  const found = active.filter(({ parentId, type }) => parentId === channel.id && type !== ChannelType.PrivateThread);
  let before: number | undefined;
  for (;;) {
    signal.throwIfAborted();
    const { threads, hasMore } = await channel.threads.fetchArchived({ type: "public", limit: PAGE, ...(before && { before }) }, false);
    const page = [...threads.values()] as AnyThreadChannel[];
    found.push(...page.filter(({ archiveTimestamp }) => (archiveTimestamp ?? 0) >= from));
    const last = page.at(-1)?.archiveTimestamp;
    if (!hasMore || !last || last < from) return found;
    before = last;
  }
}

/** Whether Discord lets the bot look back in the channel. */
const mayRead = (channel: GuildBasedChannel): boolean => {
  const { me } = channel.guild.members;
  return me !== null && channel.permissionsFor(me).has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory]);
};

/** What it found, or what there is instead when the bot may not look there. */
async function unlessClosed<T>(look: () => Promise<T>, instead: T): Promise<T> {
  try {
    return await look();
  } catch (error) {
    if (error instanceof DiscordAPIError && CLOSED.has(error.code)) return instead;
    throw error;
  }
}

/** A channel with its threads, added up. */
async function readChannel(channel: GuildBasedChannel, active: readonly AnyThreadChannel[], span: Span, signal: AbortSignal): Promise<HistoryQuarter[]> {
  const counter = createHistoryCounter();
  const threads = await unlessClosed(() => threadsOf(channel, active, span.from, signal), []);
  const places: Place[] = [
    ...(channel.isTextBased() ? [{ isThread: false, messages: channel.messages as Messages }] : []),
    ...threads.map(({ messages }) => ({ isThread: true, messages: messages as Messages })),
  ];
  for (const place of places) await unlessClosed(() => readMessages(place, span, counter, signal), undefined);
  return counter.quarters();
}

/** Everything that isn't read yet in one server. False when the streamer stopped the counting: it goes on when they start again. */
async function readServer(guild: Guild, { from_at, until_at, done_channels }: DiscordHistory, signal: AbortSignal): Promise<boolean> {
  const span = { from: Date.parse(from_at), until: Date.parse(until_at) };
  const access = await readServerAccess(guild.id);
  if (!countsHere(access)) return false;

  const wanted: { channel: GuildBasedChannel; underId: string }[] = [];
  for (const channel of guild.channels.cache.values()) {
    if (channel.isThread() || !(channel.isTextBased() || "threads" in channel) || !mayRead(channel)) continue;
    const underId = await countedUnder(channel, access);
    if (underId) wanted.push({ channel, underId });
  }
  const done = new Set(done_channels);
  const todo = wanted.filter(({ channel }) => !done.has(channel.id));
  await updateDiscordHistory(supabase, guild.id, { channels_total: done.size + todo.length });

  const active = todo.length > 0 ? ([...(await guild.channels.fetchActiveThreads(false)).threads.values()] as AnyThreadChannel[]) : [];
  for (const { channel, underId } of todo) {
    signal.throwIfAborted();
    if (!countsHere(await readServerAccess(guild.id))) return false;
    const quarters = await readChannel(channel, active, span, signal);
    await addDiscordHistory(supabase, guild.id, { channelId: channel.id, underId, quarters });
    void tellDashboard(guild.id, DISCORD_ACTIVITY_EVENT);
  }
  await updateDiscordHistory(supabase, guild.id, { finished_at: new Date().toISOString() });
  void tellDashboard(guild.id, DISCORD_ACTIVITY_EVENT);
  return true;
}

/** The servers that were prepared since the bot started. The database does it once, so asking again is no harm. */
const prepared = new Set<string>();

/** Also without beginHistory(): the dashboard may not have reached the bot when the counting went on. */
async function prepareNew(client: Client<true>): Promise<void> {
  for (const guildId of await listActiveServerIds(supabase, "analytics")) {
    const guild = prepared.has(guildId) ? undefined : client.guilds.cache.get(guildId);
    // What the bot doesn't count yet may not be left out of what it reads.
    if (guild && countsHere(await readServerAccess(guildId))) await prepare(guild);
  }
}

async function prepare(guild: Guild): Promise<void> {
  await openDiscordHistory(supabase, guild.id);
  prepared.add(guild.id);
  void tellDashboard(guild.id, DISCORD_ACTIVITY_EVENT);
}

/** The servers that are being read. */
const reading = new Map<string, Promise<void>>();
const stopping = new AbortController();
let loop: WorkLoop | null = null;

/** Starts with the servers that wait, as many as fit. What fails is tried again with the next look. */
export async function readOpenHistory(client: Client<true>): Promise<void> {
  await prepareNew(client);
  const { signal } = stopping;
  for (const history of await listOpenDiscordHistory(supabase)) {
    if (signal.aborted || reading.size >= SERVERS_AT_ONCE) return;
    const guild = client.guilds.cache.get(history.guild_id);
    if (!guild?.available || reading.has(guild.id)) continue;
    const work = readServer(guild, history, signal)
      .catch((error: unknown) => {
        if (!signal.aborted) reportAnalyticsError(error, guild.id);
        return false;
      })
      .then((finished) => {
        reading.delete(guild.id);
        // Only then there is room for the next one: what failed waits for the next look.
        if (finished) loop?.wake();
      });
    reading.set(guild.id, work);
  }
}

/** The counting just started in a server. One that had this before is left alone. */
export async function beginHistory(guild: Guild): Promise<void> {
  await prepare(guild);
  loop?.wake();
}

/** Once the bot is connected. A second call does nothing. */
export function startHistory(client: Client<true>): void {
  loop ??= startWorkLoop({ intervalMs: LOOK_MS, pass: () => readOpenHistory(client), onError: (error) => reportAnalyticsError(error) });
}

/** The channel it is in is read again after the restart. */
export async function stopHistory(): Promise<void> {
  const running = loop;
  loop = null;
  stopping.abort();
  await Promise.race([Promise.all([running?.stop(), ...reading.values()]), Bun.sleep(STOP_MS)]);
}

/** Only for tests: waits until nothing is being read. */
export const historySettled = async (): Promise<void> => void (await Promise.all(reading.values()));

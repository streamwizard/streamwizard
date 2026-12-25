import { DiscordAPIError, RateLimitError, RESTJSONErrorCodes, Routes, type REST, type RESTGetAPIApplicationGuildCommandsResult } from "discord.js";
import { TtlCache } from "@repo/ttl-cache";
import { limitWaitMs } from "@/modules/voice/refusal";
import { plainCommand, type PlainCommand } from "./plain-command";

const DAY_MS = 24 * 60 * 60_000;

/** What Discord refused before, per server and command. The same again gets the same answer, so it is left out for a day. */
const refusedBefore = new TtlCache<string>({ ttlMs: DAY_MS });
/** Servers that got all the new commands Discord allows in a day, with when to go on. */
const fullUntil = new TtlCache<number>({ ttlMs: DAY_MS });

export interface CommandsResult {
  /** Whether Discord had something else than was wanted. */
  changed: boolean;
  /** Names of commands Discord doesn't take. */
  refused: string[];
  /** The ones of them that were refused just now. */
  newlyRefused: string[];
  /** Set when new commands had to wait: when to go on with them. */
  goOnAt: number | null;
}

/** How long Discord takes no new commands. Null for any other error: short limits are waited out by the client. */
const dayLimitMs = (error: unknown): number | null => {
  if (error instanceof RateLimitError) return limitWaitMs(error);
  return error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.MaximumDailyApplicationCommandCreatesReached ? DAY_MS : null;
};
const isRefusal = (error: unknown): boolean => error instanceof DiscordAPIError && error.status === 400;
const isGone = (error: unknown): boolean => error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownApplicationCommand;

type Route = ReturnType<typeof Routes.applicationGuildCommands>;

interface ServerCommands {
  rest: REST;
  route: Route;
  guildId: string;
  /** What the server has, by PlainCommand.key. */
  current: ReadonlyMap<string, PlainCommand & { id: string }>;
  wanted: readonly PlainCommand[];
}

/**
 * One command at a time, so the one Discord refuses doesn't keep the others
 * out: first what has to go, then what changed, then what is new. New ones stop
 * when the server has had all it gets for today.
 */
async function setOneByOne({ rest, route, guildId, current, wanted }: ServerCommands): Promise<void> {
  const keep = new Set(wanted.map(({ key }) => key));
  for (const { key, id } of current.values()) {
    if (keep.has(key)) continue;
    await rest.delete(`${route}/${id}`).catch((error) => {
      if (!isGone(error)) throw error;
    });
  }

  const todo = wanted.filter(({ key, text }) => current.get(key)?.text !== text);
  const isNew = ({ key }: PlainCommand) => !current.has(key);
  for (const command of [...todo.filter((one) => !isNew(one)), ...todo.filter(isNew)]) {
    if (isNew(command) && fullUntil.get(guildId)) return;
    try {
      await rest.post(route, { body: command.body });
    } catch (error) {
      const waitMs = dayLimitMs(error);
      if (waitMs !== null) fullUntil.set(guildId, Date.now() + waitMs, { ttlMs: waitMs });
      else if (isRefusal(error)) refusedBefore.set(`${guildId}:${command.key}`, command.text);
      else throw error;
    }
  }
}

/** Makes the server's commands exactly these. Asks Discord first what is there, and sends nothing when that is right. */
export async function setServerCommands(rest: REST, applicationId: string, guildId: string, all: readonly PlainCommand[]): Promise<CommandsResult> {
  const route = Routes.applicationGuildCommands(applicationId, guildId);
  const there = (await rest.get(route)) as RESTGetAPIApplicationGuildCommandsResult;
  const current = new Map(there.map((command) => [plainCommand(command).key, { ...plainCommand(command), id: command.id }]));

  const isRefused = ({ key, text }: PlainCommand) => refusedBefore.get(`${guildId}:${key}`) === text;
  const before = all.filter(isRefused);
  // A refused change leaves the version that is there. A refused new one is left out.
  const wanted = all.flatMap((command) => (before.includes(command) ? (current.get(command.key) ?? []) : command));
  const server = { rest, route, guildId, current, wanted };

  const isSame = wanted.length === current.size && wanted.every(({ key, text }) => current.get(key)?.text === text);
  if (!isSame) {
    // Sent as a whole the new ones would be refused, and what has to go would stay.
    if (fullUntil.get(guildId)) await setOneByOne(server);
    else {
      try {
        await rest.put(route, { body: wanted.map(({ body }) => body) });
      } catch (error) {
        // Discord takes all of them or none.
        const waitMs = dayLimitMs(error);
        if (waitMs === null && !isRefusal(error)) throw error;
        if (waitMs !== null) fullUntil.set(guildId, Date.now() + waitMs, { ttlMs: waitMs });
        await setOneByOne(server);
      }
    }
  }

  const refused = all.filter(isRefused);
  const waits = wanted.some((command) => !current.has(command.key) && !refused.includes(command));
  return {
    changed: !isSame,
    refused: refused.map(({ name }) => name),
    newlyRefused: refused.filter((command) => !before.includes(command)).map(({ name }) => name),
    goOnAt: waits ? (fullUntil.get(guildId) ?? null) : null,
  };
}

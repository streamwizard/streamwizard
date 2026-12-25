import { spyOn } from "bun:test";
import { discordAnswers, sent, settle } from "@/test/fake-bot";

// Only for tests: the slash commands of each server as Discord keeps them, with
// Discord's rules, and the waits of the schedule. On top of test/fake-bot.ts.

type Json = Record<string, unknown>;

/** The commands of each server, by server id. */
export const commandsIn = new Map<string, Json[]>();

/** Set to change what Discord answers. */
export const discord: {
  /** Names of commands it doesn't take. */
  refuses: Set<string>;
  /** How many new commands a server gets today. */
  newToday: number;
  /** What it says when that is over. */
  tooMany: () => Response;
  /** Servers the bot was added to without its commands. */
  closed: Set<string>;
} = { refuses: new Set(), newToday: 200, tooMany: () => no(400, 30034), closed: new Set() };

const no = (status: number, code: number, headers: Record<string, string> = {}) => Response.json({ code, message: "No", retry_after: Number(headers["Retry-After"] ?? 0) }, { status, headers });
/** Discord's other way to say it: a rate limit that lasts for hours. */
export const limitedFor = (seconds: number) => () => no(429, 30034, { "Retry-After": String(seconds), "X-RateLimit-Scope": "shared" });

let nextId = 0;

/** Discord fills in what the bot left out. */
const kept = (guildId: string, body: Json, before: Json | undefined): Json => ({
  default_member_permissions: null,
  nsfw: false,
  description: "",
  dm_permission: true,
  contexts: null,
  integration_types: [0],
  description_localizations: null,
  name_localizations: null,
  ...body,
  id: before?.id ?? `5500000000000${100 + nextId++}`,
  application_id: "80000000000000000",
  guild_id: guildId,
  version: "1",
});

function answer(method: string, path: string): Response | null {
  const [, guildId, commandId] = /^\/applications\/\d+\/guilds\/(\d+)\/commands(?:\/(\d+))?$/.exec(path) ?? [];
  if (!guildId) return null;
  if (discord.closed.has(guildId)) return no(403, 50001);
  const there = commandsIn.get(guildId) ?? [];
  if (method === "GET") return Response.json(there);
  if (method === "DELETE") {
    commandsIn.set(guildId, there.filter(({ id }) => id !== commandId));
    return there.some(({ id }) => id === commandId) ? new Response(null, { status: 204 }) : no(404, 10063);
  }

  const body = sent.at(-1)!.body as Json | Json[];
  const same = (one: Json) => there.find((other) => other.name === one.name && other.type === one.type);
  const bodies = [body].flat();
  if (bodies.some(({ name }) => discord.refuses.has(String(name)))) return no(400, 50035);
  const added = bodies.filter((one) => !same(one)).length;
  if (added > discord.newToday) return discord.tooMany();
  discord.newToday -= added;
  const saved = bodies.map((one) => kept(guildId, one, same(one)));
  commandsIn.set(guildId, Array.isArray(body) ? saved : [...there.filter((one) => one.id !== saved[0]!.id), ...saved]);
  return Response.json(Array.isArray(body) ? saved : saved[0]);
}

/** Call it before each test, after resetBot(). */
export function resetCommands(): void {
  commandsIn.clear();
  Object.assign(discord, { refuses: new Set(), newToday: 200, tooMany: () => no(400, 30034), closed: new Set() });
  discordAnswers.with = answer;
}

export const namesIn = (guildId: string): string[] => (commandsIn.get(guildId) ?? []).map(({ name }) => String(name)).sort();

const waits = spyOn(globalThis, "setTimeout");
const stopped = spyOn(globalThis, "clearTimeout");
/** The ones that ended already, by their place in `waits`. */
const over = new Set<number>();

/** Lets every wait of this long end, give or take a second, and whatever comes of it. */
export async function letPass(ms: number): Promise<void> {
  const ends = waits.mock.calls.flatMap(([run, wait], index) => {
    if (over.has(index) || Math.abs((wait ?? 0) - ms) >= 1000) return [];
    over.add(index);
    return stopped.mock.calls.some(([timer]) => timer === waits.mock.results[index]?.value) ? [] : [run];
  });
  for (const run of ends) run();
  await settle();
}

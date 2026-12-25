import type { Client, Guild } from "discord.js";
import type { z } from "zod";
import { type BotRefusal, type BotRefusalCode, routeIdSchema } from "@repo/discord-bot-client/contract";
import { getServerAccess, type StreamerServerAccess } from "@/modules/servers/access";

// One route of the contract in @repo/discord-bot-client, for one streamer's
// server. A feature makes its routes with serverRoute() in its own folder and
// lists them in its BotFeature; http/app.ts mounts them. Nothing in here knows
// Hono, so a route is tested by calling the bot's API.

/** What the app hands a route, after it checked the token and that a streamer added the server. */
export interface RouteRequest {
  client: Client<true>;
  guildId: string;
  /** `:id` in the path. */
  id: string | undefined;
  json: unknown;
}

export interface RouteAnswer {
  status: 200 | 400 | 404 | 409 | 422 | 502;
  body: object;
}

export interface ServerRoute {
  /** The part after /internal/servers/:guildId. */
  path: string;
  answer(request: RouteRequest): Promise<RouteAnswer>;
}

const STATUS: Record<BotRefusalCode, RouteAnswer["status"]> = {
  not_in_server: 404,
  not_found: 404,
  ended: 409,
  channel: 409,
  busy: 409,
  other: 409,
  design: 422,
  partly_sent: 502,
};

/** Throw it in a route to say no. The message is shown to whoever pressed the button: say what is wrong and what to do. */
export class BotRefusalError extends Error {
  constructor(
    readonly code: BotRefusalCode,
    sentence: string,
  ) {
    super(sentence);
    this.name = "BotRefusalError";
  }
}

export const NOT_IN_SERVER = "The bot isn't in this server. Add it again, then try once more.";
const ENDED = "The bot is paused in this server, so it can't do this now. Open the server's page to see why.";

export function refuse({ code, message }: BotRefusalError): RouteAnswer {
  return { status: STATUS[code], body: { code, error: message.slice(0, 500) } satisfies BotRefusal };
}

interface ContractRoute<Body, Answer> {
  path: string;
  body: z.ZodType<Body>;
  answer: z.ZodType<Answer>;
}

/** A route that works whatever the state of the server, also when the bot has left it. */
export function anyStateRoute<Body, Answer extends object>(
  { path, body: schema }: ContractRoute<Body, Answer>,
  run: (request: Omit<RouteRequest, "json" | "id"> & { body: Body; id: string }) => Promise<Answer>,
): ServerRoute {
  return {
    path,
    async answer({ client, guildId, id = "", json }) {
      const body = schema.safeParse(json);
      if (!body.success || (path.includes(":id") && !routeIdSchema.safeParse(id).success)) {
        return { status: 400, body: { error: "Invalid request" } };
      }
      try {
        return { status: 200, body: await run({ client, guildId, body: body.data, id }) };
      } catch (error) {
        if (error instanceof BotRefusalError) return refuse(error);
        throw error;
      }
    },
  };
}

export interface ServerCall<Body> {
  guild: Guild;
  access: StreamerServerAccess;
  body: Body;
  /** `:id` in the path: a row in our database. "" for a route without one. */
  id: string;
}

/** A route that takes something away, for a server the bot is in. Cleaning up also works in one without a plan. */
export function cleanUpRoute<Body, Answer extends object>(
  route: ContractRoute<Body, Answer>,
  run: (call: ServerCall<Body>) => Promise<Answer>,
): ServerRoute {
  return anyStateRoute(route, async ({ client, guildId, body, id }) => {
    const access = await getServerAccess(guildId);
    const guild = client.guilds.cache.get(guildId);
    if (!guild || access.kind === "own" || access.kind === "none") throw new BotRefusalError("not_in_server", NOT_IN_SERVER);
    return run({ guild, access, body, id });
  });
}

/**
 * A route that starts something new, so only for an active server the bot is
 * in. The switch of a feature isn't checked: posting a ticket panel or a test
 * message before switching the feature on is fine.
 */
export function serverRoute<Body, Answer extends object>(
  route: ContractRoute<Body, Answer>,
  run: (call: ServerCall<Body>) => Promise<Answer>,
): ServerRoute {
  return cleanUpRoute(route, async (call) => {
    if (call.access.kind === "ended") throw new BotRefusalError("ended", ENDED);
    return run(call);
  });
}

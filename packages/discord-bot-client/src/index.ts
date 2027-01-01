import "server-only";
import { z } from "zod";
import { reportError } from "@repo/sentry";
import { createReportThrottle } from "@repo/sentry/throttle";
import type { ServiceScope, ServiceTokenClaims } from "@repo/service-token";
import { botRefusalSchema, type BotRefusalCode, SERVER_ROUTES, SERVERS_PATH, VIEWER_ROUTES, VIEWERS_PATH } from "./contract";

// Asks the Discord bot to do something at once. What has to be kept is saved in
// the database before the call, so a call that fails never undoes a save.

export type BotResult<T> =
  | { ok: true; data: T }
  /** The bot said no. `error` says why, in a sentence for the user. */
  | { ok: false; reason: "refused"; code: BotRefusalCode; error: string }
  /** No answer we can use: not set up here, no connection, too late, or not a real answer. */
  | { ok: false; reason: "unreachable"; error: string };

export interface DiscordBotClientConfig {
  /** The bot's internal address (DISCORD_BOT_INTERNAL_URL). Without it every call is "unreachable". */
  baseUrl: string | undefined;
  /** The Authorization header for one call, or null when this app can't make one. `serviceAuthHeader` from
   *  @repo/service-token does this. */
  authorization: (scope: ServiceScope, claims?: ServiceTokenClaims) => Promise<string | null>;
}

interface Call {
  scope: ServiceScope;
  claims?: ServiceTokenClaims;
  path: string;
  body: unknown;
  timeoutMs: number;
  /** Goes with an error report: where it was sent, never who it is about. */
  report: Record<string, string>;
}

type Failure = "not_set_up" | "not_signed" | "no_connection" | "no_answer";
type Reply = { failure: Failure } | { status: number; ok: boolean; body: unknown };

/** A route of the contract for one server. */
interface ServerRoute<Body, Answer> {
  path: string;
  body: z.ZodType<unknown, Body>;
  answer: z.ZodType<Answer>;
}

/** The bot only takes note, and does the work after it answered. */
const NOTE_TIMEOUT_MS = 5_000;
/** One or two requests to Discord. */
const SHORT_TIMEOUT_MS = 15_000;
/** A message per request. */
const REMOVE_TIMEOUT_MS = 30_000;
/** The same, and banners go up with them. */
const PUBLISH_TIMEOUT_MS = 60_000;

const NOT_REACHED = "Couldn't reach the bot. Try again in a minute.";
/** The bot may have done it. */
const NOT_CONFIRMED = "The bot didn't confirm that. Check Discord before you try again.";

const STAFF_WORDS: Record<Failure, string> = {
  not_set_up: "The bot's internal API isn't configured",
  not_signed: "Couldn't authorize the call to the bot",
  no_connection: "Couldn't reach the bot",
  no_answer: "Couldn't reach the bot",
};

/** The connection broke after the request went out, as when the bot restarts in the middle of it. */
const BROKEN = new Set<unknown>(["UND_ERR_SOCKET", "ECONNRESET", "EPIPE"]);

/** Whether the bot can have done what it was asked, although no answer came. */
function mayHaveArrived(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  // Node says why in the cause.
  const reason = error.cause instanceof Error ? error.cause : error;
  return error.name === "TimeoutError" || ("code" in reason && BROKEN.has(reason.code));
}

const unreachable = (error: string) => ({ ok: false, reason: "unreachable", error }) as const;

const allowNoAddressReport = createReportThrottle({ intervalMs: Number.POSITIVE_INFINITY });

/** Once per process: the user only reads that the bot can't be reached, and trying again doesn't help. */
function reportNoAddress(): void {
  if (!allowNoAddressReport("address")) return;
  reportError(new Error("DISCORD_BOT_INTERNAL_URL is not set, so this app can't reach the Discord bot"), "discord.bot-call.no-address");
}

function fillPath(path: string, params: Record<string, string>): string {
  return path.replace(/:(\w+)/g, (_, name: string) => encodeURIComponent(params[name] ?? ""));
}

export function createDiscordBotClient({ baseUrl, authorization }: DiscordBotClientConfig) {
  async function send({ scope, claims, path, body, timeoutMs, report }: Call): Promise<Reply> {
    if (!baseUrl) {
      reportNoAddress();
      return { failure: "not_set_up" };
    }
    let header: string | null;
    try {
      header = await authorization(scope, claims);
    } catch (error) {
      reportError(error, "discord.bot-call.sign", report);
      return { failure: "not_signed" };
    }
    if (!header) return { failure: "not_set_up" };

    try {
      const res = await fetch(new URL(path, baseUrl), {
        method: "POST",
        headers: { Authorization: header, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
        cache: "no-store",
      });
      return { status: res.status, ok: res.ok, body: await res.json().catch(() => undefined) };
    } catch (error) {
      reportError(error, "discord.bot-call", report);
      return { failure: mayHaveArrived(error) ? "no_answer" : "no_connection" };
    }
  }

  /** A route of the contract: its answer is checked, and only a refusal the bot explains reaches the user. */
  async function ask<Answer>(answer: z.ZodType<Answer>, call: Call): Promise<BotResult<Answer>> {
    const reply = await send(call);
    if ("failure" in reply) return unreachable(reply.failure === "no_answer" ? NOT_CONFIRMED : NOT_REACHED);

    if (reply.ok) {
      const parsed = answer.safeParse(reply.body);
      if (parsed.success) return { ok: true, data: parsed.data };
    } else {
      const refusal = botRefusalSchema.safeParse(reply.body);
      if (refusal.success) return { ok: false, reason: "refused", ...refusal.data };
      // The bot runs, but Discord isn't connected yet.
      if (reply.status === 503) return unreachable(NOT_REACHED);
    }
    reportError(new Error(`the bot gave an answer that isn't in the contract (${reply.status})`), "discord.bot-call.answer", call.report);
    return unreachable(reply.ok || reply.status >= 500 ? NOT_CONFIRMED : NOT_REACHED);
  }

  function askServer<Body, Answer>(
    route: ServerRoute<Body, Answer>,
    guildId: string,
    body: Body,
    { timeoutMs, id = "" }: { timeoutMs: number; id?: string },
  ): Promise<BotResult<Answer>> {
    return ask(route.answer, {
      scope: "discord-servers",
      claims: { guild: guildId },
      path: fillPath(SERVERS_PATH + route.path, { guildId, id }),
      body,
      timeoutMs,
      report: { path: route.path, guildId },
    });
  }

  return {
    /**
     * The staff routes of our own server (`/internal/guilds/:guildId`, scope
     * `discord-guilds`), which only web-admin may call. The answer isn't checked,
     * and every no of the bot is a refusal.
     */
    async callGuild<T = { ok: true }>(
      guildId: string,
      path: string,
      body: unknown = {},
      { timeoutMs = 5_000 }: { timeoutMs?: number } = {},
    ): Promise<BotResult<T>> {
      const reply = await send({
        scope: "discord-guilds",
        path: `/internal/guilds/${guildId}${path}`,
        body,
        timeoutMs,
        report: { path },
      });
      if ("failure" in reply) return unreachable(STAFF_WORDS[reply.failure]);
      if (reply.ok) return { ok: true, data: (reply.body ?? {}) as T };
      const { data } = z.object({ error: z.string() }).safeParse(reply.body);
      return { ok: false, reason: "refused", code: "other", error: data?.error ?? `Bot returned ${reply.status}` };
    },

    /** For after every save about a server. `switchedOn`: see the contract. */
    refreshServer: (guildId: string, body: { switchedOn?: string[] } = {}) =>
      askServer(SERVER_ROUTES.refresh, guildId, body, { timeoutMs: NOTE_TIMEOUT_MS }),

    leaveServer: (guildId: string) => askServer(SERVER_ROUTES.leave, guildId, {}, { timeoutMs: SHORT_TIMEOUT_MS }),

    publishMessage: (guildId: string, messageId: string, body: { channelId: string }) =>
      askServer(SERVER_ROUTES.publishMessage, guildId, body, { timeoutMs: PUBLISH_TIMEOUT_MS, id: messageId }),

    takeDownMessage: (guildId: string, messageId: string) =>
      askServer(SERVER_ROUTES.takeDownMessage, guildId, {}, { timeoutMs: REMOVE_TIMEOUT_MS, id: messageId }),

    deleteMessage: (guildId: string, messageId: string) =>
      askServer(SERVER_ROUTES.deleteMessage, guildId, {}, { timeoutMs: REMOVE_TIMEOUT_MS, id: messageId }),

    /** `null` takes the "connect your Twitch account" message away. */
    placeLinkPanel: (guildId: string, body: { channelId: string | null }) =>
      askServer(SERVER_ROUTES.linkPanel, guildId, body, { timeoutMs: SHORT_TIMEOUT_MS }),

    /** `null` takes the message with the Join button of the viewer queue away. */
    placeQueueCard: (guildId: string, body: { channelId: string | null }) =>
      askServer(SERVER_ROUTES.queueCard, guildId, body, { timeoutMs: SHORT_TIMEOUT_MS }),

    testWelcome: (guildId: string) => askServer(SERVER_ROUTES.testWelcome, guildId, {}, { timeoutMs: PUBLISH_TIMEOUT_MS }),

    testLeave: (guildId: string) => askServer(SERVER_ROUTES.testLeave, guildId, {}, { timeoutMs: PUBLISH_TIMEOUT_MS }),

    testBoost: (guildId: string) => askServer(SERVER_ROUTES.testBoost, guildId, {}, { timeoutMs: PUBLISH_TIMEOUT_MS }),
    testBirthday: (guildId: string) => askServer(SERVER_ROUTES.testBirthday, guildId, {}, { timeoutMs: PUBLISH_TIMEOUT_MS }),

    /** For a list on a page: a page that is waiting is worth less than a list without names. */
    readMemberNames: (guildId: string, userIds: string[]) =>
      askServer(SERVER_ROUTES.memberNames, guildId, { userIds }, { timeoutMs: NOTE_TIMEOUT_MS }),

    publishTicketPanel: (guildId: string, panelId: string, body: { channelId: string }) =>
      askServer(SERVER_ROUTES.publishTicketPanel, guildId, body, { timeoutMs: PUBLISH_TIMEOUT_MS, id: panelId }),

    removeTicketPanel: (guildId: string, panelId: string) =>
      askServer(SERVER_ROUTES.removeTicketPanel, guildId, {}, { timeoutMs: REMOVE_TIMEOUT_MS, id: panelId }),

    /** For after a viewer linked their Discord account to a Twitch account. */
    viewerLinked: (discordUserId: string) =>
      ask(VIEWER_ROUTES.linked.answer, {
        scope: "discord-viewers",
        claims: { viewer: discordUserId },
        path: VIEWERS_PATH + VIEWER_ROUTES.linked.path,
        body: { discordUserId },
        timeoutMs: NOTE_TIMEOUT_MS,
        report: { path: VIEWER_ROUTES.linked.path },
      }),
  };
}

import { discordBotToken } from "../env";
import {
  DiscordErrorCode,
  DiscordForbiddenError,
  DiscordMemberNotFoundError,
  DiscordNotFoundError,
  DiscordRateLimitError,
  DiscordRefusedError,
  DiscordRoleNotFoundError,
  DiscordUnavailableError,
  DiscordUnknownChannelError,
  DiscordUnknownEventError,
  DiscordUnknownGuildError,
  DiscordUnknownMessageError,
  type DiscordApiError,
} from "../errors";
import { retryAfterSeconds } from "./retry-after";
import { idsInRoute } from "./route";
import { USER_AGENT } from "./user-agent";

const DISCORD_API_BASE = "https://discord.com/api/v10";
const TIMEOUT_MS = 10_000;

// A read that hits a 429 with a short wait is retried in place; anything
// longer surfaces as DiscordRateLimitError so the caller can decide.
const RETRY_429_MAX_SECONDS = 3;
const RETRY_429_ATTEMPTS = 2;

/** Discord's longest audit log reason. */
const REASON_MAX = 512;
/** How much of an answer goes in an error's message. Discord's own answers are shorter, a page in front of it isn't. */
const ANSWER_MAX = 500;

export interface DiscordRequest {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  /** Shown in the server's audit log. */
  reason?: string;
  /** The bot token to use; DISCORD_BOT_TOKEN when left out. */
  token?: string;
  /** How the error's message starts, e.g. "Couldn't send message in channel 4". */
  failed?: string;
}

/** Asks Discord with the bot's token. Every failure is one of the errors in errors.ts. */
export async function discordRequest<T>(path: string, request: DiscordRequest = {}): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await send<T>(path, request);
    } catch (error) {
      const isRead = (request.method ?? "GET") === "GET";
      if (!isRead || attempt >= RETRY_429_ATTEMPTS) throw error;
      if (!(error instanceof DiscordRateLimitError) || error.retryAfterSeconds > RETRY_429_MAX_SECONDS) throw error;
      const wait = error.retryAfterSeconds * 1000 + 50;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

async function send<T>(path: string, { method = "GET", body, reason, token, failed }: DiscordRequest): Promise<T> {
  // Without the query: a member search holds what somebody typed.
  const place = path.split("?")[0];
  const what = failed ?? `Discord ${method} ${place} failed`;
  const headers = {
    Authorization: `Bot ${token ?? discordBotToken()}`,
    "User-Agent": USER_AGENT,
    ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    ...(reason ? { "X-Audit-Log-Reason": auditLogReason(reason) } : {}),
  };

  let res: Response;
  let text: string;
  try {
    res = await fetch(`${DISCORD_API_BASE}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    text = await res.text();
  } catch (error) {
    // Bun puts the whole address on what it throws, the query included.
    if (error instanceof Error && "path" in error) error.path = place;
    throw new DiscordUnavailableError(`${what}: ${String(error)}`, null, { cause: error });
  }

  if (!res.ok) throw refusal(res, text, what, path);
  if (res.status === 204 && method !== "GET") return undefined as T;
  const answer = parseAnswer(text);
  // Discord always answers with an object or a list. Anything else says nothing about what was asked.
  if (typeof answer !== "object" || answer === null) {
    throw new DiscordUnavailableError(`${what}: ${res.status} without an answer we can read`, res.status);
  }
  return answer as T;
}

/** The header holds URL-encoded text. Half an emoji can't be encoded, so it is cut between characters and a stray half is dropped. */
function auditLogReason(reason: string): string {
  return encodeURIComponent(Array.from(reason).slice(0, REASON_MAX).join("").replace(/[\ud800-\udfff]/gu, ""));
}

function parseAnswer(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function refusal(res: Response, text: string, what: string, path: string): DiscordApiError {
  const { code, retry_after } = (parseAnswer(text) ?? {}) as { code?: unknown; retry_after?: unknown };
  if (res.status === 429) return new DiscordRateLimitError(retryAfterSeconds(res.headers, retry_after));

  const message = `${what}: ${res.status} ${text.slice(0, ANSWER_MAX)}`;
  // A refusal without a code of Discord's own comes from something in front of
  // it, and a 401 is about our token: neither says anything about what was asked.
  if (typeof code !== "number" || code === DiscordErrorCode.CloudflareBlock || res.status === 401 || res.status >= 500) {
    return new DiscordUnavailableError(message, res.status);
  }
  if (res.status === 403) return new DiscordForbiddenError(message, code);
  // Code 0 is an address that Discord doesn't have, not something that is gone.
  if (res.status === 404 && code !== 0) return goneError(code, path) ?? new DiscordNotFoundError(message, code);
  return new DiscordRefusedError(message, res.status, code);
}

/** The error that names what is gone, when the request was about that very thing. */
function goneError(code: number, path: string): DiscordNotFoundError | null {
  const { guildId, channelId, messageId, userId, roleId, eventId } = idsInRoute(path);
  switch (code) {
    case DiscordErrorCode.UnknownGuild:
      return guildId ? new DiscordUnknownGuildError(guildId) : null;
    case DiscordErrorCode.UnknownChannel:
      return channelId ? new DiscordUnknownChannelError(channelId) : null;
    case DiscordErrorCode.UnknownMessage:
      return channelId && messageId ? new DiscordUnknownMessageError(channelId, messageId) : null;
    // Somebody whose account is gone isn't a member either.
    case DiscordErrorCode.UnknownMember:
    case DiscordErrorCode.UnknownUser:
      return userId ? new DiscordMemberNotFoundError(userId) : null;
    case DiscordErrorCode.UnknownRole:
      return roleId ? new DiscordRoleNotFoundError(roleId) : null;
    case DiscordErrorCode.UnknownScheduledEvent:
      return eventId ? new DiscordUnknownEventError(eventId) : null;
    default:
      return null;
  }
}

/** For a lookup where "there is none" is a normal answer: null when Discord says so with one of these codes, and only then. */
export function nullOn(...codes: number[]): (error: unknown) => null {
  return (error) => {
    if (error instanceof DiscordNotFoundError && codes.includes(error.code)) return null;
    throw error;
  };
}

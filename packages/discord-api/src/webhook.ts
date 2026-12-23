import { DiscordRateLimitError } from "./channel";
import type { DiscordEmbed } from "./dm";

/**
 * Posts a message through a Discord webhook (a workflow's "Post to Discord"
 * step). Takes the webhook's id and token, never a URL: the request always
 * goes to discord.com's own webhook API, so a stored value can't point it
 * anywhere else. The token is a secret, so no error thrown here holds it.
 */

const WEBHOOK_ID = /^\d{17,20}$/;
const WEBHOOK_TOKEN = /^[A-Za-z0-9_-]{60,100}$/;

/** Discord won't take this post as it is (a name it doesn't allow, a picture or embed it can't use): sending it again won't help. */
export class DiscordWebhookRefusedError extends Error {
  constructor(
    readonly status: number,
    /** Discord's own error code, when it gave one. */
    readonly code?: number,
  ) {
    super(`Discord refused the webhook post: ${status}`);
    this.name = "DiscordWebhookRefusedError";
  }
}

/** The webhook was deleted or its token reset: posting again won't help. */
export class DiscordWebhookGoneError extends Error {
  constructor() {
    super("Discord webhook no longer exists");
    this.name = "DiscordWebhookGoneError";
  }
}

/** No answer (`code`), or Discord having a bad moment (`status`). Holds nothing else of the request, not even as its cause. */
export class DiscordWebhookRequestError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
  ) {
    super(`Discord webhook request failed: ${status ?? code}`);
    this.name = "DiscordWebhookRequestError";
  }
}

/** A code such as "ConnectionRefused" or "TimeoutError"; anything that isn't one plain word is dropped. */
function requestErrorCode(error: unknown): string {
  const { code, name } = (error ?? {}) as { code?: unknown; name?: unknown };
  return [code, name].find((value): value is string => typeof value === "string" && /^[A-Za-z_]{1,40}$/.test(value)) ?? "unknown";
}

/** A wait in seconds as Discord gives it (a number, or a header's text), or null when there is none. */
function seconds(value: unknown): number | null {
  const wait = typeof value === "string" ? Number.parseFloat(value) : value;
  return typeof wait === "number" && Number.isFinite(wait) ? wait : null;
}

export type DiscordWebhookMessage = {
  /** The text above the embeds; may be empty when there are embeds. */
  content: string;
  /** Shown instead of the webhook's own name, up to 80 characters. */
  username?: string;
  /** Shown instead of the webhook's own picture: an https link. */
  avatarUrl?: string;
  /** Up to 10, already within Discord's limits (the caller cuts them). */
  embeds?: DiscordEmbed[];
};

/** Posts the message and returns its id. Mentions in it never ping anyone. */
export async function executeDiscordWebhook(webhook: { id: string; token: string }, message: DiscordWebhookMessage): Promise<{ id: string }> {
  if (!WEBHOOK_ID.test(webhook.id) || !WEBHOOK_TOKEN.test(webhook.token)) throw new DiscordWebhookGoneError();
  const res = await fetch(`https://discord.com/api/v10/webhooks/${webhook.id}/${webhook.token}?wait=true`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      content: message.content.slice(0, 2000),
      ...(message.username ? { username: message.username.slice(0, 80) } : {}),
      ...(message.avatarUrl ? { avatar_url: message.avatarUrl } : {}),
      ...(message.embeds?.length ? { embeds: message.embeds.slice(0, 10) } : {}),
      // Text from viewers can hold @everyone or a role mention: none of it pings.
      allowed_mentions: { parse: [] },
    }),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  }).catch((error: unknown) => {
    throw new DiscordWebhookRequestError(requestErrorCode(error));
  });
  const body = ((await res.json().catch(() => null)) ?? {}) as { id?: unknown; code?: unknown; retry_after?: unknown };
  // A block in front of Discord answers with a page instead of JSON, and says how long only in the header.
  if (res.status === 429) throw new DiscordRateLimitError(seconds(body.retry_after) ?? seconds(res.headers.get("retry-after")) ?? 60);
  if (res.status === 404 || res.status === 401) throw new DiscordWebhookGoneError();
  if (res.status >= 400 && res.status < 500) throw new DiscordWebhookRefusedError(res.status, typeof body.code === "number" ? body.code : undefined);
  if (!res.ok) throw new DiscordWebhookRequestError("status", res.status);
  return { id: typeof body.id === "string" ? body.id : "" };
}

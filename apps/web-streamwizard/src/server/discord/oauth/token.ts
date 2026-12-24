import "server-only";

import { z } from "zod";
import { type DiscordConnection, getDiscordTokenConnections, getDiscordTokenOwner } from "@repo/discord-api";
import { snowflakeSchema } from "@repo/schemas/ids";
import { reportError } from "@repo/sentry";
import { env } from "@/lib/env";
import type { DiscordGrant } from "./visit";

// The only place that holds somebody's Discord token. It lives as long as one
// job, is revoked after it, and never goes to the browser, a log or the database.

const TOKEN_URL = "https://discord.com/api/oauth2/token";
const TIMEOUT_MS = 10_000;

const tokenSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.literal("Bearer"),
  /** Only with the `bot` scope: the server the bot was just added to. */
  guild: z.object({ id: snowflakeSchema, name: z.string().min(1).max(100), icon: z.string().nullish() }).optional(),
});

export interface InstalledGuild {
  id: string;
  name: string;
  iconHash: string | null;
}

/** refused: Discord doesn't take the code, so start again. unreachable: no usable answer, so try again later. */
export class DiscordOAuthError extends Error {
  override name = "DiscordOAuthError";
  constructor(
    readonly kind: "refused" | "unreachable",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

async function postForm(url: string, form: Record<string, string>): Promise<Response> {
  const credentials = Buffer.from(`${env.DISCORD_CLIENT_ID}:${env.DISCORD_CLIENT_SECRET}`).toString("base64");
  try {
    return await fetch(url, {
      method: "POST",
      headers: { Authorization: `Basic ${credentials}` },
      body: new URLSearchParams(form),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (cause) {
    throw new DiscordOAuthError("unreachable", "Discord didn't answer", { cause });
  }
}

async function exchangeCode({ code, verifier, redirectUri }: DiscordGrant) {
  const response = await postForm(TOKEN_URL, {
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
  });
  // Only the status in the error: the body can hold a token.
  if (!response.ok) {
    const isOurs = response.status >= 400 && response.status < 500 && response.status !== 429;
    throw new DiscordOAuthError(isOurs ? "refused" : "unreachable", `Discord's token exchange answered ${response.status}`);
  }
  const token = tokenSchema.safeParse(await response.json().catch(() => null));
  if (!token.success) throw new DiscordOAuthError("unreachable", "Discord's token exchange gave an answer we can't read");
  return token.data;
}

/** Ends every token of this authorization. A failure is only reported: the token ends by itself within a week. */
async function revoke(token: string): Promise<void> {
  try {
    const response = await postForm(`${TOKEN_URL}/revoke`, { token, token_type_hint: "access_token" });
    if (!response.ok) throw new DiscordOAuthError("unreachable", `Discord's token revoke answered ${response.status}`);
  } catch (error) {
    reportError(error, "discord.oauth.revoke");
  }
}

export interface DiscordTokenJob {
  /** The server from the token answer, the only one to trust. Null when no bot was added. */
  guild: InstalledGuild | null;
  /** The Discord account that said yes. */
  me: () => Promise<{ id: string }>;
  /** What that account has connected, also what isn't verified or was revoked. Only with the `connections` scope. */
  connections: () => Promise<DiscordConnection[]>;
}

async function answered<T>(question: Promise<T>, failed: string): Promise<T> {
  try {
    return await question;
  } catch (cause) {
    throw new DiscordOAuthError("unreachable", failed, { cause });
  }
}

/**
 * Exchanges the code, runs `job`, and revokes the token whatever happens.
 * Throws DiscordOAuthError when the code gives no token; an error of the job
 * itself comes through as it is.
 */
export async function withDiscordToken<T>(grant: DiscordGrant, job: (discord: DiscordTokenJob) => Promise<T>): Promise<T> {
  const { access_token: token, guild } = await exchangeCode(grant);
  try {
    return await job({
      guild: guild ? { id: guild.id, name: guild.name, iconHash: guild.icon ?? null } : null,
      me: async () => {
        const { id } = await answered(getDiscordTokenOwner(token), "Discord didn't say who said yes");
        return { id };
      },
      connections: () => answered(getDiscordTokenConnections(token), "Discord didn't say what is connected"),
    });
  } finally {
    await revoke(token);
  }
}

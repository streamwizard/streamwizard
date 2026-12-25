import "server-only";

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { z } from "zod";
import { reportError } from "@repo/sentry";
import { env } from "@/lib/env";
import { discordVisitStartSchema } from "@/schemas/discord";
import { DISCORD_FLOWS, type DiscordPurpose } from "./flows";

// One visit to Discord's permission screen and back. What we need to trust the
// answer sits in a cookie only this browser has: it is for one purpose, one
// account and one address, works once, and is over after ten minutes.

const AUTHORIZE_URL = "https://discord.com/oauth2/authorize";
/** Who has to say it is answering (`iss`), so another service's answer can't be passed off as Discord's. */
const ISSUER = "https://discord.com";
const VISIT_SECONDS = 10 * 60;

const visitSchema = z.object({
  purpose: z.string(),
  state: z.string().min(1),
  verifier: z.string().min(43),
  userId: z.string().nullable(),
  redirectUri: z.string(),
  expiresAt: z.number(),
  from: discordVisitStartSchema.optional(),
});
type Visit = z.infer<typeof visitSchema>;
/** The server a visit started at, and the feature it was for. Only to pick the page it ends on. */
export type VisitStart = z.infer<typeof discordVisitStartSchema>;

/** What withDiscordToken needs to exchange the code. */
export interface DiscordGrant {
  code: string;
  verifier: string;
  redirectUri: string;
}

export type DiscordAnswer =
  | { ok: true; grant: DiscordGrant; from?: VisitStart }
  | {
      ok: false;
      /** Only from a visit this account started. */
      from?: VisitStart;
      /**
       * expired: not a visit this browser and account started just now.
       * cancelled: they said no at Discord.
       * refused: Discord answered with something else than a yes. Already reported.
       */
      reason: "expired" | "cancelled" | "refused";
    };

// The __Host- prefix: only this exact host can set it, so no other site on our
// domain can put a visit of its own in somebody's browser.
const cookieName = (purpose: DiscordPurpose) => `__Host-discord-${purpose}`;
const COOKIE = { httpOnly: true, secure: true, sameSite: "lax", path: "/" } as const;

const randomToken = () => randomBytes(32).toString("base64url");
const sha256 = (value: string) => createHash("sha256").update(value).digest();
const isSame = (a: string, b: string) => timingSafeEqual(sha256(a), sha256(b));

/**
 * Remembers a new visit in this browser and gives the address at Discord to
 * send it to. Only from a server action or a route handler: a page can't set a
 * cookie. `params` go to Discord as they are.
 */
export async function startDiscordVisit(
  purpose: DiscordPurpose,
  { userId, params = {}, from }: { userId: string | null; params?: Record<string, string>; from?: VisitStart },
): Promise<string> {
  const { callbackPath, scopes } = DISCORD_FLOWS[purpose];
  const visit: Visit = {
    purpose,
    state: randomToken(),
    verifier: randomToken(),
    userId,
    redirectUri: new URL(callbackPath, env.NEXT_PUBLIC_BASE_URL).toString(),
    expiresAt: Date.now() + VISIT_SECONDS * 1000,
    from,
  };
  (await cookies()).set(cookieName(purpose), JSON.stringify(visit), { ...COOKIE, maxAge: VISIT_SECONDS });

  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    ...params,
    client_id: env.DISCORD_CLIENT_ID,
    response_type: "code",
    redirect_uri: visit.redirectUri,
    scope: scopes.join(" "),
    state: visit.state,
    code_challenge: sha256(visit.verifier).toString("base64url"),
    code_challenge_method: "S256",
  }).toString();
  return url.toString();
}

function parseVisit(raw: string | undefined): Visit | null {
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    // Not something we wrote.
    return null;
  }
  return visitSchema.safeParse(value).data ?? null;
}

/**
 * Checks what Discord sent back, in the callback of this purpose. `userId` is
 * who is signed in now: the same as when the visit started. Nothing is asked
 * from Discord yet, so the caller can still say no before the code is used.
 */
export async function finishDiscordVisit(
  purpose: DiscordPurpose,
  query: URLSearchParams,
  { userId }: { userId: string | null },
): Promise<DiscordAnswer> {
  const jar = await cookies();
  const name = cookieName(purpose);
  const visit = parseVisit(jar.get(name)?.value);
  // The answer to an older visit leaves the newer one of another tab alone.
  if (!visit || !isSame(visit.state, query.get("state") ?? "")) return { ok: false, reason: "expired" };

  // Not delete(): that leaves out Secure, and a browser ignores a __Host- cookie without it.
  jar.set(name, "", { ...COOKIE, maxAge: 0 });
  const redirectUri = new URL(DISCORD_FLOWS[purpose].callbackPath, env.NEXT_PUBLIC_BASE_URL).toString();
  if (visit.purpose !== purpose || visit.redirectUri !== redirectUri) return { ok: false, reason: "expired" };
  if (visit.userId !== userId) return { ok: false, reason: "expired" };
  const { from } = visit;
  if (visit.expiresAt <= Date.now()) return { ok: false, reason: "expired", from };

  const refused = (why: string): DiscordAnswer => {
    reportError(new Error(`Discord's answer was refused: ${why}`), "discord.oauth.answer", { purpose });
    return { ok: false, reason: "refused", from };
  };
  if (query.get("iss") !== ISSUER) return refused("it doesn't say it is from Discord");
  const error = query.get("error");
  if (error === "access_denied") return { ok: false, reason: "cancelled", from };
  if (error) return refused(/^[a-z_]{1,40}$/.test(error) ? error : "an unknown error");
  const code = query.get("code");
  if (!code) return refused("no code");

  return { ok: true, grant: { code, verifier: visit.verifier, redirectUri }, from };
}

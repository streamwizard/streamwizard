import "server-only";

import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { z } from "zod";
import { snowflakeSchema } from "@repo/schemas/ids";
import { TtlCache } from "@repo/ttl-cache";
import { env } from "@/lib/env";

// What Discord just told us about a viewer, kept between two of our pages.
// Viewers have no account here, so it sits in a cookie of their own browser,
// signed by us: a page or a form only ever acts on what is in it.

const COOKIE = "__Host-discord-viewer";
const STEP_SECONDS = 10 * 60;
const OPTIONS = { httpOnly: true, secure: true, sameSite: "lax", path: "/" } as const;

const twitchAccountSchema = z.object({ id: z.string().regex(/^\d{1,20}$/), login: z.string().min(1), name: z.string().min(1) });
export type TwitchAccount = z.infer<typeof twitchAccountSchema>;

const stepSchema = z.discriminatedUnion("step", [
  /** Which of these Twitch accounts to connect: all proven to be theirs. */
  z.object({ step: z.literal("choose"), discordUserId: snowflakeSchema, accounts: z.array(twitchAccountSchema).min(1) }),
  /** Whether to disconnect this Discord account. */
  z.object({ step: z.literal("disconnect"), discordUserId: snowflakeSchema }),
  /** Done, and what to say about it. */
  z.object({ step: z.literal("connected"), name: z.string(), isNew: z.boolean() }),
]);
type ViewerStep = z.infer<typeof stepSchema>;
type StepOf<Name extends ViewerStep["step"]> = Extract<ViewerStep, { step: Name }>;

const signedSchema = z.object({ id: z.string().min(1), expiresAt: z.number(), content: stepSchema });

/** Steps that were used, so an answer counts once, also when a browser sends the old cookie again. */
const used = new TtlCache<true>({ ttlMs: STEP_SECONDS * 1000, maxEntries: 10_000 });

const signature = (payload: string) => createHmac("sha256", env.DISCORD_CLIENT_SECRET).update(`viewer-link.${payload}`).digest();

function open(cookie: string | undefined): z.infer<typeof signedSchema> | null {
  const [payload, signed] = cookie?.split(".") ?? [];
  if (!payload || !signed) return null;
  const given = Buffer.from(signed, "base64url");
  const ours = signature(payload);
  if (given.length !== ours.length || !timingSafeEqual(given, ours)) return null;
  // Ours, so it parses: only an older release can have written another shape.
  const parsed = signedSchema.safeParse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
  if (!parsed.success || parsed.data.expiresAt <= Date.now() || used.get(parsed.data.id)) return null;
  return parsed.data;
}

/** Remembers what comes next in this browser, for ten minutes. Not from a page: that can't set a cookie. */
export async function setStep(content: ViewerStep): Promise<void> {
  const payload = Buffer.from(
    JSON.stringify({ id: randomUUID(), expiresAt: Date.now() + STEP_SECONDS * 1000, content } satisfies z.infer<typeof signedSchema>),
  ).toString("base64url");
  (await cookies()).set(COOKIE, `${payload}.${signature(payload).toString("base64url")}`, { ...OPTIONS, maxAge: STEP_SECONDS });
}

async function findStep<Name extends ViewerStep["step"]>(name: Name): Promise<{ id: string; content: StepOf<Name> } | null> {
  const found = open((await cookies()).get(COOKIE)?.value);
  return found?.content.step === name ? { id: found.id, content: found.content as StepOf<Name> } : null;
}

/** This step, to show it. Null when it isn't this browser's step now. */
export const readStep = async <Name extends ViewerStep["step"]>(name: Name): Promise<StepOf<Name> | null> =>
  (await findStep(name))?.content ?? null;

/** This step, to act on it: after this it is over. */
export async function takeStep<Name extends ViewerStep["step"]>(name: Name): Promise<StepOf<Name> | null> {
  const found = await findStep(name);
  if (!found) return null;
  used.set(found.id, true);
  // Not delete(): that leaves out Secure, and a browser ignores a __Host- cookie without it.
  (await cookies()).set(COOKIE, "", { ...OPTIONS, maxAge: 0 });
  return found.content;
}

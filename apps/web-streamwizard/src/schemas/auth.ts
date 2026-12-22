import { z } from "zod";
import { TWITCH_SCOPE_FEATURES } from "@repo/schemas/twitch-scopes";

/** A `?next=` path handed to a sign-in action. safeNextPath() still decides whether it stays on this site. */
export const nextPathSchema = z.string().max(2048).nullish();

export const authorizeTwitchFeatureSchema = z.object({
  features: z.array(z.union([z.enum(TWITCH_SCOPE_FEATURES), z.literal("base")])).min(1).max(TWITCH_SCOPE_FEATURES.length + 1),
  next: nextPathSchema,
});

// One UTM value. A value that is too long, or holds an "@" (some mail tools
// put the recipient's address in utm_content), is dropped on its own without
// losing the rest of the source.
const utmValue = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((value) => !value.includes("@"))
  .optional()
  .catch(undefined);

/**
 * Where a visitor came from, as the browser saw it on the first page of the
 * tab they signed up from (see lib/tracking/signup-source.ts). Unknown keys
 * are dropped. Travels through the Twitch sign-in inside the callback URL.
 */
export const signupSourceSchema = z.object({
  referrer: z.hostname().max(253).nullable().catch(null),
  // A CMS preview path is the secret that opens the draft, so it never leaves.
  landing_path: z
    .string()
    .startsWith("/")
    .max(200)
    .catch("/")
    .transform((path) => (path.startsWith("/preview/") ? "/preview/[token]" : path)),
  cta: z.string().regex(/^[a-z0-9_]{1,40}$/).optional().catch(undefined),
  utm_source: utmValue,
  utm_medium: utmValue,
  utm_campaign: utmValue,
  utm_content: utmValue,
  utm_term: utmValue,
});

export type SignupSource = z.infer<typeof signupSourceSchema>;

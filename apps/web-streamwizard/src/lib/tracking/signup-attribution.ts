import type { SignupChannel, SignupSourceProps } from "@repo/posthog/server";
import { type SignupSource, signupSourceSchema } from "@/schemas/auth";

/*
 * First touch for sign-ups, server side. The login action packs the source
 * the browser reported into the callback URL (`src`), so it survives the trip
 * through Supabase and Twitch without a cookie; the Twitch callback unpacks
 * it and adds it to `login_completed` when the account is new.
 */

/** Query parameter on the Twitch callback URL that carries the source. */
export const SIGNUP_SOURCE_PARAM = "src";

export function encodeSignupSource(source: SignupSource): string {
  return Buffer.from(JSON.stringify(source)).toString("base64url");
}

/** The source from the callback URL, or null when it is missing or not ours. */
export function decodeSignupSource(param: string | null): SignupSource | null {
  if (!param || param.length > 4096) return null;
  try {
    const parsed = signupSourceSchema.safeParse(JSON.parse(Buffer.from(param, "base64url").toString("utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

// Host suffixes per channel. AI comes before search: gemini.google.com is a
// Google host but an assistant, not a results page.
const HOSTS: [Exclude<SignupChannel, "paid" | "email" | "referral" | "campaign" | "direct">, string[]][] = [
  [
    "ai",
    [
      "chatgpt.com",
      "chat.openai.com",
      "perplexity.ai",
      "claude.ai",
      "gemini.google.com",
      "copilot.microsoft.com",
      "chat.mistral.ai",
      "you.com",
      "phind.com",
    ],
  ],
  [
    "search",
    ["google.", "bing.com", "duckduckgo.com", "search.brave.com", "yahoo.com", "ecosia.org", "yandex.", "baidu.com", "startpage.com", "qwant.com"],
  ],
  [
    "social",
    [
      "youtube.com",
      "youtu.be",
      "tiktok.com",
      "instagram.com",
      "facebook.com",
      "x.com",
      "t.co",
      "twitter.com",
      "reddit.com",
      "twitch.tv",
      "discord.com",
      "discord.gg",
      "linkedin.com",
      "threads.net",
      "bsky.app",
      "kick.com",
    ],
  ],
];

// `google.` matches google.com, google.nl and google.co.uk; the rest match
// the host itself or any subdomain of it.
function hostMatches(host: string, pattern: string): boolean {
  if (pattern.endsWith(".")) return host.startsWith(pattern) || host.includes(`.${pattern}`);
  return host === pattern || host.endsWith(`.${pattern}`);
}

function channelOfHost(host: string): SignupChannel | null {
  for (const [channel, patterns] of HOSTS) {
    if (patterns.some((pattern) => hostMatches(host, pattern))) return channel;
  }
  return null;
}

// utm_source is a free name ("tiktok", "google", "newsletter"), so it is
// matched by the first label of each known host.
function channelOfUtmSource(source: string): SignupChannel | null {
  const name = source.toLowerCase();
  for (const [channel, patterns] of HOSTS) {
    if (patterns.some((pattern) => pattern.split(".")[0] === name)) return channel;
  }
  return null;
}

export function signupChannel(source: SignupSource): SignupChannel {
  const medium = source.utm_medium?.toLowerCase();
  if (medium && /^(cpc|ppc|paid|paid[_-].*|.*[_-]ads?|display|retargeting)$/.test(medium)) return "paid";
  if (medium && /^(e-?mail|newsletter)$/.test(medium)) return "email";
  if (medium && /^(social|social[_-].*|organic[_-]social)$/.test(medium)) return "social";
  if (source.referrer) return channelOfHost(source.referrer) ?? "referral";
  if (source.utm_source) return channelOfUtmSource(source.utm_source) ?? "campaign";
  return "direct";
}

/** The properties `login_completed` carries for a new account. */
export function signupSourceProps(source: SignupSource): SignupSourceProps {
  return {
    signup_channel: signupChannel(source),
    signup_referrer: source.referrer,
    signup_landing_path: source.landing_path,
    ...(source.cta ? { signup_cta: source.cta } : {}),
    ...(source.utm_source ? { utm_source: source.utm_source } : {}),
    ...(source.utm_medium ? { utm_medium: source.utm_medium } : {}),
    ...(source.utm_campaign ? { utm_campaign: source.utm_campaign } : {}),
    ...(source.utm_content ? { utm_content: source.utm_content } : {}),
    ...(source.utm_term ? { utm_term: source.utm_term } : {}),
  };
}

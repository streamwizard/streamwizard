// Page addresses as they may leave the browser, for events (scrub.ts) and for
// recordings (replay-mask.ts).
//
// Addresses hold what people type (a clip search), names (a clip folder) and
// sign-in codes. So this keeps the parameters on a short list and drops every
// other one: a new filter on some page stays out until someone adds it here.
//
// Everything on the list is a campaign tag or one of our own fixed words.
// Never add one that can hold a name, a title, an id of a person or typed text.
const KEPT_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
  "ref",
  // /dashboard: the wizard goes on after linking Discord.
  "onboarding",
  // /dashboard/upgrade: the product someone reached for.
  "feature",
  // /auth/auth-code-error: which sign-in went wrong, and why.
  "provider",
  "reason",
]);

// CMS preview links (/preview/<token>) show unpublished drafts to whoever
// has the link.
const PREVIEW_PATH = /\/preview\/[A-Za-z0-9_-]{8,}/g;
// The address of a clip folder is made from its name.
const CLIP_FOLDER_PATH = /^((?:https?:\/\/[^/]+)?\/dashboard\/clips\/).+$/;
// A streamer's Discord server, by its id.
const DISCORD_SERVER_PATH = /\/dashboard\/discord\/\d{15,}/g;
// Links to a clip, a channel or its Twitch dashboard hold the channel's name.
const TWITCH_PATH = /^(https?:\/\/(?:[^/]+\.)?twitch\.tv)\/.*$/i;

/** Hides preview tokens and Discord servers anywhere in a text. */
export function maskPaths(text: string): string {
  return text.replace(PREVIEW_PATH, "/preview/[token]").replace(DISCORD_SERVER_PATH, "/dashboard/discord/[server]");
}

/** A full address, or one that starts at our own site ("/pricing", "?page=2"). */
export function isAddress(text: string): boolean {
  return /^(?:https?:\/\/|\/|\?)/i.test(text);
}

/** Some mail tools put the reader's own address in utm_content. */
export function isSafeCampaignTag(value: string): boolean {
  return !value.includes("@");
}

function keptQuery(query: string): string {
  const kept = [...new URLSearchParams(query)].filter(([name, value]) => KEPT_PARAMS.has(name) && isSafeCampaignTag(value));
  return kept.length > 0 ? `?${new URLSearchParams(kept)}` : "";
}

export function cleanAddress(address: string): string {
  const [, path = "", query = "", hash = ""] = /^([^?#]*)(?:\?([^#]*))?(?:#([\s\S]*))?$/.exec(address) ?? [];
  if (CLIP_FOLDER_PATH.test(path)) return path.replace(CLIP_FOLDER_PATH, "$1[folder]");
  if (TWITCH_PATH.test(path)) return path.replace(TWITCH_PATH, "$1");
  // A heading on the page (#alerts) stays. Anything longer than one word can hold more.
  return maskPaths(path) + keptQuery(query) + (/^[\w-]+$/.test(hash) ? `#${hash}` : "");
}

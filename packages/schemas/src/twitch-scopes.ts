/**
 * Twitch OAuth scopes, grouped by the feature that needs them.
 *
 * `base` is what every account gets at sign-in: the scopes behind the EventSub
 * subscriptions the overlays consume, plus the Helix calls any dashboard page
 * can make. Every other key is a feature set, requested only once the account
 * can actually use that feature, so the consent screen never lists a
 * permission StreamWizard would not exercise for this user.
 *
 * Adding a Helix call or an EventSub type means adding its scope here first.
 * A scope earns its own set only when it is tied to a product; otherwise it
 * belongs in base or it does not belong at all.
 *
 * Twitch issues a token with exactly the scopes of that one authorization (no
 * union with earlier grants), which is why `twitchScopesFor` always starts
 * from base: a feature-only request would hand back a token that breaks chat.
 *
 * @see https://dev.twitch.tv/docs/authentication/scopes
 */
export const TWITCH_SCOPE_SETS = {
  base: [
    // Identity. Supabase's Twitch provider reads the email claim.
    "openid",
    "user:read:email",
    // Chat over EventSub: the channel.chat.* subscriptions run on the
    // broadcaster's own user id, and Send Chat Message as the broadcaster.
    "user:read:chat",
    "user:write:chat",
    "user:bot",
    "channel:bot",
    // Overlay events: channel.follow, .cheer, .subscribe and .subscription.*,
    // .hype_train.*, .ad_break.begin, .channel_points_*, .poll.*, .prediction.*,
    // .shoutout.*
    // (manage also covers the bot's Send Shoutout action).
    "moderator:read:followers",
    "bits:read",
    "channel:read:subscriptions",
    "channel:read:hype_train",
    "channel:read:ads",
    "channel:read:redemptions",
    "channel:read:polls",
    "channel:read:predictions",
    "moderator:manage:shoutouts",
    // Goal widgets: Get Creator Goals and channel.goal.*.
    "channel:read:goals",
    // Bot variables and actions: Get Chatters, Send Chat Announcement.
    "moderator:read:chatters",
    "moderator:manage:announcements",
    // Stream markers (read on the VOD page, created from the deck and the
    // bot) and the deck's title/category editor.
    "user:read:broadcast",
    "channel:manage:broadcast",
    // Clips: Create Clip, Create Clip From VOD, Get Clips Download.
    "clips:edit",
    "channel:manage:clips",
    // The VOD page's delete button.
    "channel:manage:videos",
  ],
  // The cloud OBS instance goes live with the user's own key (rest-api
  // GET /api/obs-nodes/users/:id/stream-key). Only accounts holding the cloud_obs
  // product can use it, so only they are asked for it.
  cloud_obs: ["channel:read:stream_key"],
  // Alert box events that need one more permission each, asked for only when
  // the streamer turns that alert on. Apart, so a VIP alert never makes the
  // consent screen say "moderate".
  // channel.ban: the ban and timeout alerts.
  alert_bans: ["channel:moderate"],
  // channel.vip.add: the new VIP alert.
  alert_vips: ["channel:read:vips"],
  // channel.moderator.add: the new mod alert.
  alert_mods: ["moderation:read"],
  // Get Channel Editors: "Editors" in who can use a command or a workflow. Chat has no badge for them.
  role_editors: ["channel:read:editors"],
  // Workflow steps that act on the channel, asked for only when a workflow
  // uses one. One set each, so a poll never asks to "moderate".
  // Create Poll.
  workflow_polls: ["channel:manage:polls"],
  // Create Prediction.
  workflow_predictions: ["channel:manage:predictions"],
  // Ban User and Unban User: the "Time out a viewer" and "Ban or unban" steps.
  workflow_timeouts: ["moderator:manage:banned_users"],
  // Start Raid and Cancel Raid.
  workflow_raids: ["channel:manage:raids"],
  // Chat modes (slow, followers, subs, emotes, unique, chat delay) and shield mode.
  workflow_chat_settings: ["moderator:manage:chat_settings", "moderator:manage:shield_mode"],
  // Delete a chat message, clear chat, warn a chatter.
  workflow_chat_cleanup: ["moderator:manage:chat_messages", "moderator:manage:warnings"],
  // Add or remove a VIP.
  workflow_vips: ["channel:manage:vips"],
  // Run an ad, snooze the next one.
  workflow_ads: ["channel:edit:commercial", "channel:manage:ads"],
  // Create channel point rewards for workflows, change them, complete or refund their redemptions.
  workflow_rewards: ["channel:manage:redemptions"],
  // Whisper a viewer as the streamer.
  workflow_whispers: ["user:manage:whispers"],
  // Change the streamer's own name color in chat.
  workflow_chat_color: ["user:manage:chat_color"],
  // Add or remove a moderator.
  workflow_mods: ["channel:manage:moderators"],
  // Add or remove a blocked term.
  workflow_blocked_terms: ["moderator:manage:blocked_terms"],
  // AutoMod's level, the "AutoMod held a message" trigger (automod.message.hold)
  // and letting a held message in or not.
  workflow_automod: ["moderator:manage:automod_settings", "moderator:manage:automod"],
  // Mark a chatter as monitored or restricted.
  workflow_suspicious_users: ["moderator:manage:suspicious_users"],
  // The "Someone asks to be unbanned" trigger (channel.unban_request.create) and answering it.
  workflow_unban_requests: ["moderator:manage:unban_requests"],
  // The Twitch schedule: add or cancel a stream, vacation mode.
  workflow_schedule: ["channel:manage:schedule"],
  // Block or unblock a user from the streamer's account.
  workflow_blocks: ["user:manage:blocked_users"],
  // Change the channel bio.
  workflow_bio: ["user:edit"],
  // Read the running charity campaign.
  workflow_charity: ["channel:read:charity"],
} as const satisfies Record<string, readonly string[]>;

export type TwitchScopeFeature = Exclude<keyof typeof TWITCH_SCOPE_SETS, "base">;
export type TwitchScope = (typeof TWITCH_SCOPE_SETS)[keyof typeof TWITCH_SCOPE_SETS][number];

/**
 * The product (products.id) that entitles an account to each feature set, or
 * null for a set any account may turn on. The authorize action only requests
 * a product set whose product the user holds, so a crafted call cannot widen
 * consent beyond what the account can use; a free set is only requested when
 * the user asks for it, or already granted it.
 */
export const TWITCH_SCOPE_FEATURE_PRODUCTS: Record<TwitchScopeFeature, string | null> = {
  cloud_obs: "cloud_obs",
  alert_bans: null,
  alert_vips: null,
  alert_mods: null,
  role_editors: null,
  workflow_polls: null,
  workflow_predictions: null,
  workflow_timeouts: null,
  workflow_raids: null,
  workflow_chat_settings: null,
  workflow_chat_cleanup: null,
  workflow_vips: null,
  workflow_ads: null,
  workflow_rewards: null,
  workflow_whispers: null,
  workflow_chat_color: null,
  workflow_mods: null,
  workflow_blocked_terms: null,
  workflow_automod: null,
  workflow_suspicious_users: null,
  workflow_unban_requests: null,
  workflow_schedule: null,
  workflow_blocks: null,
  workflow_bio: null,
  workflow_charity: null,
};

export const TWITCH_SCOPE_FEATURES = Object.keys(TWITCH_SCOPE_FEATURE_PRODUCTS) as TwitchScopeFeature[];

/** The full scope list to request for an authorization covering `features`. */
export function twitchScopesFor(features: readonly TwitchScopeFeature[]): TwitchScope[] {
  const scopes = new Set<TwitchScope>(TWITCH_SCOPE_SETS.base);
  for (const feature of features) {
    for (const scope of TWITCH_SCOPE_SETS[feature]) scopes.add(scope);
  }
  return [...scopes];
}

/**
 * Which of a feature's scopes (or base's) the stored token lacks. Base grows
 * too, and a token from before a base scope was added lacks it until the user
 * signs in again.
 *
 * `granted` is null for an account whose token has not been validated since
 * the scope column was added. Those tokens were issued under the old sign-in,
 * which asked for everything, so null reads as "nothing missing" rather than
 * nagging every existing user until the hourly sweep reaches them.
 */
export function missingTwitchScopes(granted: readonly string[] | null | undefined, feature: TwitchScopeFeature | "base"): TwitchScope[] {
  if (granted == null) return [];
  const have = new Set(granted);
  return TWITCH_SCOPE_SETS[feature].filter((scope) => !have.has(scope));
}

/**
 * Whether a stored token carries every scope of a feature set. Unlike
 * `missingTwitchScopes`, an unsynced token (null) counts as not granted: it is
 * for the sets asked for on demand, which no token from before them can hold.
 */
export function hasTwitchFeature(granted: readonly string[] | null | undefined, feature: TwitchScopeFeature): boolean {
  if (granted == null) return false;
  return missingTwitchScopes(granted, feature).length === 0;
}

/**
 * The feature sets one authorization should ask for. Twitch replaces the
 * token with exactly what is requested, so this keeps what the account has:
 * every product set it is entitled to, every free set its token already
 * carries, plus `requested`. A free set nobody asked for is never added, so a
 * cloud OBS user is not handed a "moderate" consent screen.
 */
export function twitchAuthorizationFeatures({
  entitled,
  granted,
  requested,
}: {
  /** Product sets whose product the account holds. */
  entitled: readonly TwitchScopeFeature[];
  /** The stored token's scopes. */
  granted: readonly string[] | null | undefined;
  /** The sets that triggered this authorization; "base" or none when no feature did. */
  requested: readonly (TwitchScopeFeature | "base")[];
}): TwitchScopeFeature[] {
  const out = new Set<TwitchScopeFeature>(entitled);
  for (const feature of TWITCH_SCOPE_FEATURES) {
    if (TWITCH_SCOPE_FEATURE_PRODUCTS[feature] === null && hasTwitchFeature(granted, feature)) out.add(feature);
  }
  for (const feature of requested) {
    if (feature !== "base" && TWITCH_SCOPE_FEATURE_PRODUCTS[feature] === null) out.add(feature);
  }
  return [...out];
}

/**
 * The feature sets a previous token had and a new one lost. A plain sign-in
 * asks for base only, so without a second, silent round trip a re-login would
 * quietly take back a stream key or turn a granted alert off.
 */
export function lostTwitchFeatures(
  before: readonly string[] | null | undefined,
  after: readonly string[] | null | undefined
): TwitchScopeFeature[] {
  return TWITCH_SCOPE_FEATURES.filter(
    (feature) => hasTwitchFeature(before, feature) && !hasTwitchFeature(after, feature)
  );
}

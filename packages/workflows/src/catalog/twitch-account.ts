import { z } from "zod";
import { defineAction, type StepDef } from "./types";

/**
 * Steps that act as the streamer's own account rather than the channel:
 * whispers, name color, blocks and the bio. Each behind its own scope set.
 */

/** Send Whisper: 500 characters to someone who never whispered you (10,000 otherwise; we keep to 500). */
export const WHISPER_MAX = 500;
/** Update User: the bio's length. */
export const BIO_MAX = 300;

export const twitchWhisper = defineAction({
  type: "twitch.whisper",
  kind: "action",
  provider: "twitch",
  category: "Chat",
  label: "Whisper a viewer",
  icon: "message-circle-more",
  help: "Send someone a private whisper from your account. Twitch needs a verified phone number on your account, allows 40 new people a day, and may quietly drop whispers it thinks are spam.",
  config: z.object({ userId: z.string().trim().min(1).max(200), message: z.string().trim().min(1).max(2000) }),
  fields: [
    { key: "userId", label: "Who", input: "user" },
    { key: "message", label: "Message", input: "template", testTagged: true, help: `Twitch keeps the first ${WHISPER_MAX} characters.` },
  ],
  requires: { scopes: ["user:manage:whispers"] },
  summary: (c) => `Whisper: ${c.message}`,
});

/** Update User Chat Color's named colors (hex needs Turbo or Prime, so it's left out). */
export const CHAT_COLORS = [
  { value: "random", label: "A random one" },
  { value: "blue", label: "Blue" },
  { value: "blue_violet", label: "Blue violet" },
  { value: "cadet_blue", label: "Cadet blue" },
  { value: "chocolate", label: "Chocolate" },
  { value: "coral", label: "Coral" },
  { value: "dodger_blue", label: "Dodger blue" },
  { value: "firebrick", label: "Firebrick" },
  { value: "golden_rod", label: "Goldenrod" },
  { value: "green", label: "Green" },
  { value: "hot_pink", label: "Hot pink" },
  { value: "orange_red", label: "Orange red" },
  { value: "red", label: "Red" },
  { value: "sea_green", label: "Sea green" },
  { value: "spring_green", label: "Spring green" },
  { value: "yellow_green", label: "Yellow green" },
] as const;
type ChatColor = (typeof CHAT_COLORS)[number]["value"];

export const twitchChatColor = defineAction({
  type: "twitch.chat_color",
  kind: "action",
  provider: "twitch",
  category: "Chat",
  label: "Change my name color",
  icon: "palette",
  help: "Change the color of your own name in chat.",
  config: z.object({ color: z.enum(CHAT_COLORS.map((c) => c.value) as [ChatColor, ...ChatColor[]]).default("random") }),
  fields: [{ key: "color", label: "Color", input: "select", options: CHAT_COLORS }],
  initialConfig: { color: "random" },
  requires: { scopes: ["user:manage:chat_color"] },
  summary: (c) => `Name color: ${CHAT_COLORS.find((o) => o.value === c.color)?.label ?? c.color}`,
});

export const BLOCK_REASONS = [
  { value: "none", label: "No reason" },
  { value: "spam", label: "Spam" },
  { value: "harassment", label: "Harassment" },
  { value: "other", label: "Other" },
] as const;

export const twitchBlockUser = defineAction({
  type: "twitch.block_user",
  kind: "action",
  skippedInTest: "Nobody is blocked or unblocked in a test run.",
  provider: "twitch",
  category: "Account",
  label: "Block or unblock a user",
  icon: "user-x",
  help: "Block someone from your account (no whispers, hidden in chat for you), or unblock them. Never you.",
  config: z.object({
    userId: z.string().trim().min(1).max(200),
    state: z.enum(["block", "unblock"]).default("block"),
    reason: z.enum(["none", "spam", "harassment", "other"]).default("none"),
  }),
  fields: [
    { key: "userId", label: "Who", input: "user" },
    {
      key: "state",
      label: "Do",
      input: "select",
      options: [
        { value: "block", label: "Block them" },
        { value: "unblock", label: "Unblock them" },
      ],
    },
    { key: "reason", label: "Reason", input: "select", options: BLOCK_REASONS, advanced: true },
  ],
  initialConfig: { state: "block", reason: "none" },
  requires: { scopes: ["user:manage:blocked_users"] },
  summary: (c) => (c.state === "block" ? "Block a user" : "Unblock a user"),
});

export const twitchBio = defineAction({
  type: "twitch.bio",
  kind: "action",
  skippedInTest: "Your bio isn't changed in a test run.",
  provider: "twitch",
  category: "Account",
  label: "Change my bio",
  icon: "id-card",
  help: `Set the bio on your Twitch channel. Twitch keeps ${BIO_MAX} characters and drops line breaks.`,
  config: z.object({ bio: z.string().trim().max(1000).default("") }),
  fields: [{ key: "bio", label: "Bio", input: "template", help: "Leave empty to clear it." }],
  requires: { scopes: ["user:edit"] },
  summary: (c) => (c.bio ? `Bio: ${c.bio}` : "Clear my bio"),
});

export const TWITCH_ACCOUNT_STEPS: readonly StepDef[] = [twitchWhisper, twitchChatColor, twitchBlockUser, twitchBio];

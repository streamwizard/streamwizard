import { z } from "zod";
import { defineAction, type StepDef } from "./types";

/**
 * Chat moderation steps. Each its own Helix endpoint, each behind an
 * on-demand scope set (workflow_chat_settings, workflow_chat_cleanup,
 * workflow_vips) asked for only when a workflow uses it.
 */

export const CHAT_MODES = [
  { value: "slow", label: "Slow mode" },
  { value: "followers", label: "Followers-only" },
  { value: "subscribers", label: "Subscribers-only" },
  { value: "emotes", label: "Emote-only" },
  { value: "unique", label: "Unique messages only" },
  { value: "delay", label: "Chat delay for non-mods" },
] as const;
type ChatMode = (typeof CHAT_MODES)[number]["value"];

const ON_OFF = [
  { value: "on", label: "Turn on" },
  { value: "off", label: "Turn off" },
] as const;

export const twitchChatMode = defineAction({
  type: "twitch.chat_mode",
  kind: "action",
  askBeforeTest: true,
  provider: "twitch",
  category: "Moderation",
  label: "Change a chat mode",
  icon: "message-square-lock",
  help: "Turn slow mode, followers-only, subs-only, emote-only, unique messages or a chat delay for non-mods on or off.",
  config: z.object({
    mode: z.enum(CHAT_MODES.map((m) => m.value) as [ChatMode, ...ChatMode[]]),
    state: z.enum(["on", "off"]).default("on"),
    /** Slow mode: seconds between messages, 3 to 120. */
    slowSeconds: z.number().int().min(3).max(120).default(30),
    /** Followers-only: minutes someone must have followed, 0 to 3 months. */
    followMinutes: z.number().int().min(0).max(129_600).default(0),
    /** Chat delay: seconds non-mod messages wait, 2, 4 or 6. */
    delaySeconds: z.enum(["2", "4", "6"]).default("2"),
  }),
  fields: [
    { key: "mode", label: "Mode", input: "select", options: CHAT_MODES },
    { key: "state", label: "On or off", input: "select", options: ON_OFF },
    { key: "slowSeconds", label: "Seconds between messages", input: "number", min: 3, max: 120, showWhen: { key: "mode", in: ["slow"] } },
    { key: "followMinutes", label: "Followed for at least (minutes)", input: "number", min: 0, max: 129_600, showWhen: { key: "mode", in: ["followers"] } },
    {
      key: "delaySeconds",
      label: "Hold non-mod messages for",
      input: "select",
      showWhen: { key: "mode", in: ["delay"] },
      options: [
        { value: "2", label: "2 seconds" },
        { value: "4", label: "4 seconds" },
        { value: "6", label: "6 seconds" },
      ],
    },
  ],
  initialConfig: { mode: "slow", state: "on" },
  requires: { scopes: ["moderator:manage:chat_settings"] },
  summary: (c) => `${CHAT_MODES.find((m) => m.value === c.mode)?.label ?? "Chat mode"} ${c.state}`,
});

export const twitchShieldMode = defineAction({
  type: "twitch.shield_mode",
  kind: "action",
  askBeforeTest: true,
  provider: "twitch",
  category: "Moderation",
  label: "Shield mode",
  icon: "shield",
  help: "Turn Twitch's shield mode on or off, with the settings you picked for it on Twitch.",
  config: z.object({ state: z.enum(["on", "off"]).default("on") }),
  fields: [{ key: "state", label: "On or off", input: "select", options: ON_OFF }],
  initialConfig: { state: "on" },
  requires: { scopes: ["moderator:manage:shield_mode"] },
  summary: (c) => `Shield mode ${c.state}`,
});

export const twitchDeleteMessage = defineAction({
  type: "twitch.delete_message",
  kind: "action",
  askBeforeTest: true,
  provider: "twitch",
  category: "Moderation",
  label: "Delete the chat message",
  icon: "message-square-x",
  help: "Delete the chat message that started this workflow. Never your own or a mod's message, and not a command used in Discord.",
  onlyWith: ["command.used", "stream.chat_message"],
  config: z.object({}),
  fields: [],
  requires: { scopes: ["moderator:manage:chat_messages"] },
  summary: () => "Delete the chat message",
});

export const twitchClearChat = defineAction({
  type: "twitch.clear_chat",
  kind: "action",
  skippedInTest: "Chat isn't cleared in a test run.",
  provider: "twitch",
  category: "Moderation",
  label: "Clear chat",
  icon: "eraser",
  help: "Delete every message in your chat, like /clear.",
  config: z.object({}),
  fields: [],
  requires: { scopes: ["moderator:manage:chat_messages"] },
  summary: () => "Clear chat",
});

export const twitchWarn = defineAction({
  type: "twitch.warn",
  kind: "action",
  askBeforeTest: true,
  provider: "twitch",
  category: "Moderation",
  label: "Warn a chatter",
  icon: "triangle-alert",
  help: "Send someone Twitch's warning. They must accept it before they can chat again.",
  config: z.object({
    userId: z.string().trim().min(1).max(200),
    reason: z.string().trim().min(1).max(500),
  }),
  fields: [
    { key: "userId", label: "Who", input: "user" },
    { key: "reason", label: "Reason", input: "template", help: "They see this." },
  ],
  requires: { scopes: ["moderator:manage:warnings"] },
  summary: (c) => `Warn: ${c.reason}`,
});

export const twitchVip = defineAction({
  type: "twitch.vip",
  kind: "action",
  askBeforeTest: true,
  provider: "twitch",
  category: "Moderation",
  label: "Add or remove a VIP",
  icon: "gem",
  help: "Make someone a VIP, or take it away. Twitch limits how many VIPs a channel has.",
  config: z.object({
    userId: z.string().trim().min(1).max(200),
    state: z.enum(["add", "remove"]).default("add"),
  }),
  fields: [
    { key: "userId", label: "Who", input: "user" },
    {
      key: "state",
      label: "Add or remove",
      input: "select",
      options: [
        { value: "add", label: "Make them a VIP" },
        { value: "remove", label: "Take VIP away" },
      ],
    },
  ],
  initialConfig: { state: "add" },
  requires: { scopes: ["channel:manage:vips"] },
  summary: (c) => (c.state === "add" ? "Make them a VIP" : "Take VIP away"),
});

export const TWITCH_MODERATION_STEPS: readonly StepDef[] = [twitchChatMode, twitchShieldMode, twitchDeleteMessage, twitchClearChat, twitchWarn, twitchVip];

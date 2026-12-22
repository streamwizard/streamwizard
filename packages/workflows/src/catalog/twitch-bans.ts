import { z } from "zod";
import { filter, SAMPLE_HEAD, SAMPLE_USER, userOutputs } from "./twitch";
import { defineAction, defineTrigger, type StepDef } from "./types";

/**
 * Who may chat: bans, mods, suspicious chatters and unban requests. Each its
 * own Helix endpoint behind its own on-demand scope set; bans share
 * workflow_timeouts with "Time out a viewer" (one Twitch scope covers both).
 */

const personId = z.string().trim().min(1).max(200);

export const twitchBan = defineAction({
  type: "twitch.ban",
  kind: "action",
  askBeforeTest: true,
  provider: "twitch",
  category: "Moderation",
  label: "Ban or unban a viewer",
  icon: "ban",
  help: "Ban someone from your chat for good, or lift a ban or timeout. Never you, and Twitch won't ban a mod.",
  config: z.object({
    userId: personId,
    state: z.enum(["ban", "unban"]).default("ban"),
    reason: z.string().trim().max(500).default(""),
  }),
  fields: [
    { key: "userId", label: "Who", input: "user" },
    {
      key: "state",
      label: "Do",
      input: "select",
      options: [
        { value: "ban", label: "Ban them" },
        { value: "unban", label: "Unban them (also ends a timeout)" },
      ],
    },
    { key: "reason", label: "Reason", input: "template", advanced: true, help: "Shown to mods in Twitch's mod view.", showWhen: { key: "state", in: ["ban"] } },
  ],
  initialConfig: { state: "ban" },
  requires: { scopes: ["moderator:manage:banned_users"] },
  summary: (c) => (c.state === "ban" ? "Ban a viewer" : "Unban a viewer"),
});

export const twitchModerator = defineAction({
  type: "twitch.moderator",
  kind: "action",
  askBeforeTest: true,
  provider: "twitch",
  category: "Moderation",
  label: "Add or remove a moderator",
  icon: "shield-user",
  help: "Make someone a mod, or take it away. Twitch won't make a VIP a mod: take VIP away first.",
  config: z.object({ userId: personId, state: z.enum(["add", "remove"]).default("add") }),
  fields: [
    { key: "userId", label: "Who", input: "user" },
    {
      key: "state",
      label: "Add or remove",
      input: "select",
      options: [
        { value: "add", label: "Make them a mod" },
        { value: "remove", label: "Take mod away" },
      ],
    },
  ],
  initialConfig: { state: "add" },
  requires: { scopes: ["channel:manage:moderators"] },
  summary: (c) => (c.state === "add" ? "Make them a mod" : "Take mod away"),
});

export const SUSPICIOUS_STATES = [
  { value: "monitor", label: "Monitor them (mods see their messages flagged)" },
  { value: "restrict", label: "Restrict them (only mods see their messages)" },
  { value: "clear", label: "Clear it (treat them normally)" },
] as const;

export const twitchSuspicious = defineAction({
  type: "twitch.suspicious_user",
  kind: "action",
  askBeforeTest: true,
  provider: "twitch",
  category: "Moderation",
  label: "Monitor or restrict a chatter",
  icon: "eye",
  help: "Mark someone as a suspicious user: monitored, restricted, or back to normal. Twitch won't mark a mod or you.",
  config: z.object({ userId: personId, state: z.enum(["monitor", "restrict", "clear"]).default("monitor") }),
  fields: [
    { key: "userId", label: "Who", input: "user" },
    { key: "state", label: "Do", input: "select", options: SUSPICIOUS_STATES },
  ],
  initialConfig: { state: "monitor" },
  requires: { scopes: ["moderator:manage:suspicious_users"] },
  summary: (c) => ({ monitor: "Monitor a chatter", restrict: "Restrict a chatter", clear: "Clear a chatter's status" })[c.state],
});

export const twitchUnbanRequestTrigger = defineTrigger({
  type: "twitch.unban_request",
  kind: "trigger",
  provider: "twitch",
  category: "Moderation",
  event: "stream.unban_request",
  label: "Someone asks to be unbanned",
  icon: "mail-question",
  help: "Runs when a banned viewer sends you an unban request.",
  config: z.object({ filter }),
  fields: [],
  outputs: [...userOutputs("user", "Requester"), { key: "text", label: "What they wrote", type: "string" }, { key: "requestId", label: "Request id", type: "string", hidden: true }],
  requires: { scopes: ["moderator:manage:unban_requests"] },
  sample: { ...SAMPLE_HEAD, type: "stream.unban_request", data: { user: SAMPLE_USER, requestId: "sample-request", text: "Sorry, it won't happen again." } },
  summary: () => "When someone asks to be unbanned",
});

export const twitchResolveUnbanRequest = defineAction({
  type: "twitch.resolve_unban_request",
  kind: "action",
  askBeforeTest: true,
  provider: "twitch",
  category: "Moderation",
  label: "Approve or deny the unban request",
  icon: "mail-check",
  help: "Answer the unban request that started this workflow. Only works with the unban request trigger. Approving unbans them.",
  onlyWith: ["stream.unban_request"],
  config: z.object({
    state: z.enum(["approve", "deny"]).default("deny"),
    note: z.string().trim().max(500).default(""),
  }),
  fields: [
    {
      key: "state",
      label: "Answer",
      input: "select",
      options: [
        { value: "approve", label: "Approve (unban them)" },
        { value: "deny", label: "Deny" },
      ],
    },
    { key: "note", label: "Note to them", input: "template", advanced: true, help: "They see this with your answer." },
  ],
  initialConfig: { state: "deny" },
  requires: { scopes: ["moderator:manage:unban_requests"] },
  summary: (c) => (c.state === "approve" ? "Approve the unban request" : "Deny the unban request"),
});

export const TWITCH_BAN_STEPS: readonly StepDef[] = [twitchBan, twitchModerator, twitchSuspicious, twitchUnbanRequestTrigger, twitchResolveUnbanRequest];

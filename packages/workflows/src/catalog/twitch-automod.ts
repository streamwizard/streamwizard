import { z } from "zod";
import { filter, SAMPLE_HEAD, SAMPLE_USER, userOutputs } from "./twitch";
import { defineAction, defineTrigger, type StepDef } from "./types";

/**
 * AutoMod and blocked terms. AutoMod's level and held messages share the
 * workflow_automod scope set; blocked terms have their own.
 */

export const AUTOMOD_LEVELS = [
  { value: "0", label: "Off" },
  { value: "1", label: "1: least strict" },
  { value: "2", label: "2" },
  { value: "3", label: "3" },
  { value: "4", label: "4: most strict" },
] as const;
type AutoModLevel = (typeof AUTOMOD_LEVELS)[number]["value"];

/** AutoMod's categories, as Update AutoMod Settings names them. */
export const AUTOMOD_CATEGORIES = [
  { key: "aggression", label: "Aggression" },
  { key: "bullying", label: "Bullying" },
  { key: "disability", label: "Disability" },
  { key: "misogyny", label: "Misogyny" },
  { key: "race_ethnicity_or_religion", label: "Race, ethnicity or religion" },
  { key: "sex_based_terms", label: "Sex-based terms" },
  { key: "sexuality_sex_or_gender", label: "Sexuality, sex or gender" },
  { key: "swearing", label: "Swearing" },
] as const;
const levelEnum = z.enum(AUTOMOD_LEVELS.map((l) => l.value) as [AutoModLevel, ...AutoModLevel[]]);

export const twitchAutoModLevel = defineAction({
  type: "twitch.automod_level",
  kind: "action",
  skippedInTest: "AutoMod isn't changed in a test run.",
  provider: "twitch",
  category: "Moderation",
  label: "Change the AutoMod level",
  icon: "bot",
  help: "Set AutoMod's overall level, from off to most strict, or a level per category. Either replaces what you set on Twitch.",
  config: z
    .object({
      mode: z.enum(["overall", "categories"]).default("overall"),
      level: levelEnum.default("2"),
      ...Object.fromEntries(AUTOMOD_CATEGORIES.map((c) => [`cat_${c.key}`, levelEnum.optional()])),
    })
    // The step replaces every category on Twitch, so none may be switched off by being left out.
    .superRefine((c, ctx) => {
      if (c.mode !== "categories") return;
      for (const { key, label } of AUTOMOD_CATEGORIES) {
        if ((c as Record<string, unknown>)[`cat_${key}`] === undefined) ctx.addIssue({ code: "custom", path: [`cat_${key}`], message: `Pick a level for ${label}.` });
      }
    }),
  fields: [
    {
      key: "mode",
      label: "Set",
      input: "select",
      options: [
        { value: "overall", label: "One overall level" },
        { value: "categories", label: "A level per category" },
      ],
    },
    { key: "level", label: "Overall level", input: "select", options: AUTOMOD_LEVELS, showWhen: { key: "mode", in: ["overall"] } },
    ...AUTOMOD_CATEGORIES.map((c) => ({ key: `cat_${c.key}`, label: c.label, input: "select" as const, options: AUTOMOD_LEVELS, showWhen: { key: "mode", in: ["categories"] } })),
  ],
  initialConfig: { mode: "overall", level: "2" },
  requires: { scopes: ["moderator:manage:automod_settings"] },
  summary: (c) => (c.mode === "categories" ? "AutoMod levels per category" : c.level === "0" ? "Turn AutoMod off" : `AutoMod level ${c.level}`),
});

export const twitchAutoModHoldTrigger = defineTrigger({
  type: "twitch.automod_hold",
  kind: "trigger",
  provider: "twitch",
  category: "Moderation",
  event: "stream.automod_hold",
  label: "AutoMod holds a message",
  icon: "message-square-warning",
  help: "Runs when AutoMod or a blocked term holds a chat message back for a mod to check.",
  config: z.object({ filter }),
  fields: [],
  outputs: [
    ...userOutputs("user", "Chatter"),
    { key: "text", label: "Held message", type: "string" },
    {
      key: "reason",
      label: "Held for",
      type: "string",
      options: [
        { value: "automod", label: "AutoMod" },
        { value: "blocked_term", label: "A blocked term" },
        { value: "blocked_link", label: "A blocked link" },
      ],
    },
    { key: "category", label: "AutoMod category", type: "string" },
    { key: "level", label: "AutoMod level", type: "number" },
    { key: "messageId", label: "Message id", type: "string", hidden: true },
  ],
  requires: { scopes: ["moderator:manage:automod"] },
  sample: {
    ...SAMPLE_HEAD,
    type: "stream.automod_hold",
    data: { user: SAMPLE_USER, messageId: "sample-held", text: "a held message", reason: "automod", category: "swearing", level: 2 },
  },
  summary: () => "When AutoMod holds a message",
});

export const twitchAutoModMessage = defineAction({
  type: "twitch.automod_message",
  kind: "action",
  askBeforeTest: true,
  provider: "twitch",
  category: "Moderation",
  label: "Allow or deny the held message",
  icon: "message-square-check",
  help: "Let the held message into chat, or throw it out. Only works with the AutoMod trigger, before a mod decides.",
  onlyWith: ["stream.automod_hold"],
  config: z.object({ action: z.enum(["allow", "deny"]).default("deny") }),
  fields: [
    {
      key: "action",
      label: "Do",
      input: "select",
      options: [
        { value: "allow", label: "Allow it into chat" },
        { value: "deny", label: "Deny it" },
      ],
    },
  ],
  initialConfig: { action: "deny" },
  requires: { scopes: ["moderator:manage:automod"] },
  summary: (c) => (c.action === "allow" ? "Allow the held message" : "Deny the held message"),
});

/** Twitch's blocked term length (3 with a wildcard). */
export const BLOCKED_TERM_LIMITS = { min: 2, max: 500 } as const;

export const twitchBlockedTerm = defineAction({
  type: "twitch.blocked_term",
  kind: "action",
  askBeforeTest: true,
  provider: "twitch",
  category: "Moderation",
  label: "Add or remove a blocked term",
  icon: "list-x",
  help: "Block a word or phrase in your chat, or unblock it. Use * as a wildcard. Removing only works on a term with the exact same text.",
  config: z.object({
    /** A template: one that comes out too short is skipped when it runs. */
    term: z
      .string()
      .trim()
      .max(BLOCKED_TERM_LIMITS.max)
      .refine((term) => term.length >= BLOCKED_TERM_LIMITS.min, `A blocked term needs at least ${BLOCKED_TERM_LIMITS.min} characters.`),
    state: z.enum(["add", "remove"]).default("add"),
  }),
  fields: [
    { key: "term", label: "Term", input: "template", help: `${BLOCKED_TERM_LIMITS.min} to ${BLOCKED_TERM_LIMITS.max} characters.` },
    {
      key: "state",
      label: "Add or remove",
      input: "select",
      options: [
        { value: "add", label: "Block it" },
        { value: "remove", label: "Unblock it" },
      ],
    },
  ],
  initialConfig: { state: "add" },
  requires: { scopes: ["moderator:manage:blocked_terms"] },
  summary: (c) => (c.state === "add" ? `Block "${c.term}"` : `Unblock "${c.term}"`),
});

export const TWITCH_AUTOMOD_STEPS: readonly StepDef[] = [twitchAutoModHoldTrigger, twitchAutoModMessage, twitchAutoModLevel, twitchBlockedTerm];

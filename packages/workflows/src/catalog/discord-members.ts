import { z } from "zod";
import { DiscordIdOrValueSchema, DiscordRoleSchema } from "./discord-fields";
import { MEMBER_FACT_OUTPUTS } from "./discord-triggers";
import { twitchLookupViewer } from "./twitch-viewer";
import { defineAction, type FieldDef, type OutputDef, type StepDef } from "./types";

/**
 * Roles in the streamer's Discord server, and who somebody is on the other
 * platform. A person can be picked by either account; from one to the other
 * goes only through a link they made themselves (/discord/link), and only for people
 * in one of the streamer's own servers.
 */

const COMMON = { kind: "action", provider: "discord", requires: { product: "discord_bot" } } as const;

/** Longest a workflow gives a role for. Longer is for good. The column takes no more. */
export const ROLE_DAYS_MAX = 365;
/** How long a role can wait for somebody to link their accounts. The bot throws older ones away. */
const WAIT_DAYS = ["7", "30", "90", "180"] as const;

/** Whose role it is: `memberId` is a Discord account, `userId` a Twitch one. */
const personShape = {
  personFrom: z.enum(["discord", "twitch"]).default("discord"),
  memberId: DiscordIdOrValueSchema.or(z.literal("")).default(""),
  /** Template that resolves to a Twitch user id. */
  userId: z.string().trim().max(200).default(""),
};

function needsPerson(c: { personFrom: "discord" | "twitch"; memberId: string; userId: string }, ctx: z.RefinementCtx): void {
  const key = c.personFrom === "discord" ? "memberId" : "userId";
  if (c[key] === "") ctx.addIssue({ code: "custom", path: [key], message: "Required" });
}

const PERSON_FIELDS: readonly FieldDef[] = [
  {
    key: "personFrom",
    label: "Pick them from",
    input: "select",
    options: [
      { value: "discord", label: "Discord" },
      { value: "twitch", label: "Twitch, if they connected their accounts" },
    ],
  },
  { key: "memberId", label: "Who", input: "discord_user", showWhen: { key: "personFrom", in: ["discord"] } },
  { key: "userId", label: "Who", input: "user", showWhen: { key: "personFrom", in: ["twitch"] } },
];

const ROLE_FIELD: FieldDef = { key: "roleId", label: "Role", input: "discord_role", assignable: true };

const LINKED: OutputDef = { key: "linked", label: "Connected their accounts", type: "boolean" };

export const discordGiveRole = defineAction({
  ...COMMON,
  type: "discord.give_role",
  askBeforeTest: true,
  category: "Community",
  label: "Give a Discord role",
  icon: "circle-plus",
  help: "Give someone a role in your Discord server, for some days or for good.",
  config: z
    .object({
      ...personShape,
      roleId: DiscordRoleSchema,
      /** 0 is for good. */
      days: z.number().int().min(0).max(ROLE_DAYS_MAX).default(0),
      /** For a Twitch viewer without a linked Discord account: leave it, or give the role when they link within this many days. */
      notLinked: z.enum(["skip", ...WAIT_DAYS]).default("skip"),
    })
    .superRefine(needsPerson),
  fields: [
    ...PERSON_FIELDS,
    ROLE_FIELD,
    { key: "days", label: "Take it off after (days)", input: "number", min: 0, max: ROLE_DAYS_MAX, help: "0 leaves it on." },
    {
      key: "notLinked",
      label: "If they haven't connected their accounts",
      input: "select",
      options: [{ value: "skip", label: "Skip this step" }, ...WAIT_DAYS.map((days) => ({ value: days, label: `Give it when they connect them within ${days} days` }))],
      showWhen: { key: "personFrom", in: ["twitch"] },
    },
  ],
  initialConfig: { personFrom: "discord", days: 0, notLinked: "skip" },
  outputs: [{ ...LINKED, showWhen: { key: "personFrom", in: ["twitch"] } }],
  summary: (c) => (c.days > 0 ? `Give a Discord role for ${c.days} ${c.days === 1 ? "day" : "days"}` : "Give a Discord role"),
});

export const discordRemoveRole = defineAction({
  ...COMMON,
  type: "discord.remove_role",
  askBeforeTest: true,
  category: "Community",
  label: "Take off a Discord role",
  icon: "circle-minus",
  help: "Take a role off someone in your Discord server, however they got it.",
  config: z.object({ ...personShape, roleId: DiscordRoleSchema }).superRefine(needsPerson),
  fields: [...PERSON_FIELDS, ROLE_FIELD],
  initialConfig: { personFrom: "discord" },
  summary: () => "Take off a Discord role",
});

export const discordLookupMember = defineAction({
  ...COMMON,
  type: "discord.lookup_member",
  category: "Look up",
  label: "Look up someone in Discord",
  icon: "user-search",
  help: "Get someone's roles, how long they are in your Discord server and whether they boost it, as it is at that moment. Changes nothing.",
  // It only looked up Twitch viewers before, so a step without the choice still does.
  config: z.object({ ...personShape, personFrom: personShape.personFrom.unwrap().default("twitch") }).superRefine(needsPerson),
  fields: PERSON_FIELDS,
  initialConfig: { personFrom: "discord" },
  outputs: [
    { ...LINKED, showWhen: { key: "personFrom", in: ["twitch"] } },
    { key: "name", label: "Their Discord name", type: "string" }, { key: "id", label: "Their Discord id", type: "string", discordPerson: "Looked-up member", hidden: true },
    ...MEMBER_FACT_OUTPUTS.map((output) => ({ ...output, key: output.key.replace("member.", "") })),
  ],
  summary: () => "Look up someone in Discord",
});

export const discordLookupTwitch = defineAction({
  ...COMMON,
  type: "discord.lookup_twitch",
  category: "Look up",
  label: "Look up a member on Twitch",
  icon: "user-search",
  help: "Get facts about a Discord member's Twitch account: if and how long they follow you, and their sub tier. Works when they connected the two. Changes nothing.",
  config: z.object({ memberId: DiscordIdOrValueSchema }),
  fields: [{ key: "memberId", label: "Who", input: "discord_user" }],
  outputs: [LINKED, ...(twitchLookupViewer.outputs ?? [])],
  requires: { ...COMMON.requires, ...twitchLookupViewer.requires },
  summary: () => "Look up a member on Twitch",
});

export const DISCORD_MEMBER_STEPS: readonly StepDef[] = [discordGiveRole, discordRemoveRole, discordLookupMember, discordLookupTwitch];

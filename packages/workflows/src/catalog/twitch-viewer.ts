import { z } from "zod";
import { defineAction, type StepDef } from "./types";

/**
 * Facts about a viewer for later checks ("Only if they follow"), without
 * changing anything on Twitch: account age, follow, sub tier.
 */

const TIER_OPTIONS = [
  { value: "", label: "Not subscribed" },
  { value: "1", label: "Tier 1" },
  { value: "2", label: "Tier 2" },
  { value: "3", label: "Tier 3" },
] as const;

export const twitchLookupViewer = defineAction({
  type: "twitch.lookup_viewer",
  kind: "action",
  provider: "twitch",
  category: "Viewers",
  label: "Look up a viewer",
  icon: "user-search",
  help: "Get facts about someone for later steps and checks: how old their account is, if and how long they follow you, and their sub tier. Changes nothing.",
  config: z.object({
    /** Template that resolves to a Twitch user id, e.g. the chatter's id. */
    userId: z.string().trim().min(1).max(200),
  }),
  fields: [{ key: "userId", label: "Who", input: "user" }],
  outputs: [
    { key: "name", label: "Their name", type: "string" },
    { key: "accountAgeDays", label: "Account age (days)", type: "number" },
    { key: "follows", label: "Follows you", type: "boolean" },
    { key: "followDays", label: "Following for (days)", type: "number" },
    { key: "subTier", label: "Sub tier", type: "string", options: TIER_OPTIONS },
    { key: "isSubscriber", label: "Subscribed", type: "boolean" },
    { key: "id", label: "Their Twitch id", type: "string", person: "The one looked up", hidden: true },
  ],
  requires: { scopes: ["moderator:read:followers", "channel:read:subscriptions"] },
  summary: () => "Look up a viewer",
});

export const TWITCH_VIEWER_STEPS: readonly StepDef[] = [twitchLookupViewer];

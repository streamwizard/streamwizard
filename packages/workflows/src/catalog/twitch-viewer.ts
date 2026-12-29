import { z } from "zod";
import { defineAction, type StepDef } from "./types";

/**
 * Facts about a viewer for later checks ("Only if they follow"), without
 * changing anything on Twitch: account age, follow, sub tier, last game.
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
  help: "Get facts about someone for later steps and checks: how old their account is, if and how long they follow you, their sub tier, and the last game they streamed. Changes nothing.",
  config: z.object({
    /** Template that resolves to a Twitch user id, e.g. the chatter's id. */
    userId: z.string().trim().min(1).max(200),
  }),
  fields: [{ key: "userId", label: "Who", input: "user" }],
  outputs: [
    { key: "name", label: "Their name", type: "string" },
    { key: "accountAge", label: "Account age", type: "string" },
    { key: "accountAgeDays", label: "Account age (days)", type: "number" },
    { key: "follows", label: "Follows you", type: "boolean" },
    { key: "followTime", label: "Following for", type: "string" },
    { key: "followDays", label: "Following for (days)", type: "number" },
    { key: "subTier", label: "Sub tier", type: "string", options: TIER_OPTIONS },
    { key: "isSubscriber", label: "Subscribed", type: "boolean" },
    { key: "lastGame", label: "Last game they streamed", type: "string" },
    { key: "channelLink", label: "Link to their channel", type: "string" },
    { key: "id", label: "Their Twitch id", type: "string", person: "Looked-up viewer", hidden: true },
  ],
  requires: { scopes: ["moderator:read:followers", "channel:read:subscriptions"] },
  summary: () => "Look up a viewer",
});

export const twitchLookupViewerByName = defineAction({
  type: "twitch.lookup_viewer_name",
  kind: "action",
  provider: "twitch",
  category: "Viewers",
  label: "Look up a viewer by name",
  icon: "user-search",
  help: "Find someone by their Twitch name, like the name after a command (!so name), and get the same facts as Look up a viewer. Changes nothing.",
  config: z.object({
    /** Template that resolves to a Twitch name; a leading @ is dropped. */
    name: z.string().trim().min(1).max(200),
  }),
  fields: [{ key: "name", label: "Twitch name", input: "template", twitchLookup: "channel", placeholder: "Pick the text after the command" }],
  outputs: twitchLookupViewer.outputs ?? [],
  requires: twitchLookupViewer.requires,
  summary: (c) => `Look up ${c.name}`,
});

export const TWITCH_VIEWER_STEPS: readonly StepDef[] = [twitchLookupViewer, twitchLookupViewerByName];

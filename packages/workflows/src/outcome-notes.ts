import { z } from "zod";

/**
 * Longer explanations for a step that was skipped or failed, shown when the
 * streamer clicks the note beside a card. The engine sends only the code
 * (`WorkflowRunMessage.note`); the words live here, so they're written once.
 */
export const OUTCOME_NOTES = {
  marker_not_live: {
    title: "Markers need a live stream",
    body: [
      "Twitch only adds a stream marker while you're live. The marker marks a moment in the VOD of that stream, so there has to be one.",
      "It also needs VODs turned on in your Twitch settings, and it doesn't work in the first few seconds after you go live.",
      "Nothing else in the workflow is affected: the run carried on with the next step.",
    ],
  },
  twitch_affiliate: {
    title: "Polls and predictions need Affiliate or Partner",
    body: [
      "Twitch only lets Affiliate and Partner channels run polls and predictions, so it said no to this one.",
      "Once your channel is an Affiliate, this step works without changing anything.",
    ],
  },
  discord_webhook_gone: {
    title: "That Discord webhook is gone",
    body: [
      "Discord said the webhook doesn't exist anymore: it was deleted, or its URL was reset.",
      "Make a new one in your Discord server (Server settings › Integrations › Webhooks), copy its URL into this step and save.",
    ],
  },
  clip_not_live: {
    title: "Clips need a live stream",
    body: [
      "Twitch only makes a clip of a stream that's on right now, so there was nothing to clip.",
      "Nothing else in the workflow is affected: the run carried on with the next step.",
    ],
  },
  reward_not_ours: {
    title: "Only StreamWizard rewards can be changed",
    body: [
      "Twitch only lets StreamWizard change, complete or refund rewards that StreamWizard made. This one was made somewhere else, or it was deleted.",
      "In the step, pick a reward from the list, or make one with New reward. You can then use it in your redemption trigger too.",
    ],
  },
  reconnect_twitch: {
    title: "Twitch needs one more permission",
    body: [
      "This step needs a permission your Twitch connection doesn't have, or no longer has.",
      "Reconnect Twitch from the banner at the top of the builder, then try again.",
    ],
  },
  state_limit: {
    title: "That value couldn't be saved",
    body: [
      "Your saved values are full, or this one is too long. You can keep 200 values for your channel, and one viewer value can hold 10,000 viewers.",
      "Remove values you don't use anymore on the Saved values page, then run the workflow again.",
    ],
  },
  viewer_value_missing: {
    title: "That value doesn't exist anymore",
    body: ["Someone deleted the value this step uses.", "Open the step and pick another value, or make a new one there."],
  },
} as const satisfies Record<string, { title: string; body: readonly string[] }>;

export type OutcomeNote = keyof typeof OUTCOME_NOTES;

export const OutcomeNoteSchema = z.enum(Object.keys(OUTCOME_NOTES) as [OutcomeNote, ...OutcomeNote[]]);

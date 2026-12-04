import type { TriggerOutcome } from "./outcome";

// Why a channel-point redeem was refunded, in words for the viewer. The
// codes come from three places: our own refusals (outcome.ts), the mod's
// action.result (status, and the reason code in `message` of a rejected
// result: Action#cannotRun, the rift's safe_zone, the minion's
// control.rejected reasons) and the follow-up events of deferred actions.
// An unknown code reads as a generic sentence; a message that is already a
// sentence (the loot crate's) is used as it is.

const REASONS: Record<string, string> = {
  // ws-server refused to send it
  not_connected: "the Minecraft server is offline",
  not_ready: "the Minecraft server is still starting",
  unsupported_action: "the server can't do that one",
  player_offline: "the streamer isn't in Minecraft right now",
  in_rift: "the streamer is hiding in their rift",
  invalid_trigger: "the reward is set up wrong",
  no_player: "the streamer has no Minecraft player linked",
  // The mod couldn't run it
  unknown_action: "the server can't do that one",
  invalid: "the reward is set up wrong",
  error: "something went wrong in the game",
  mod_error: "something went wrong in the game",
  // Action#cannotRun and the rift
  safe_zone: "the streamer is somewhere safe right now",
  looking_up: "the streamer is looking up",
  no_room: "there's no room in front of the streamer",
  not_survival: "the streamer isn't in survival mode",
  already_running: "it's already happening",
  too_low: "the streamer is too deep underground",
  trap_disabled: "that trap is turned off",
  trap_limit: "too many traps are already waiting",
  // control.rejected
  disabled: "minions are turned off",
  missing_viewer_id: "the reward is set up wrong",
  invalid_mode: "the reward is set up wrong",
  already_controlling: "you already control a minion",
  max_duration: "your minion can't last any longer",
  streamer_unavailable: "the streamer can't get a minion right now",
  world_blacklisted: "minions aren't allowed in this world",
  boss_nearby: "a boss is nearby",
  max_minions: "there are already too many minions",
  cancelled: "it was cancelled",
  no_safe_spot: "there was no safe spot for a minion",
  spawn_blocked: "there was no room for a minion",
  // Deferred follow-ups
  trap_expired: "the trap expired before it went off",
  // The Wizard (WizardAskAction#cannotRun, wizard.done)
  wizard_busy: "the Wizard is already visiting the streamer",
  wizard_disabled: "the Wizard is turned off",
  no_answer: "the Wizard couldn't come up with an answer",
  player_left: "the streamer left before the Wizard could answer",
  interrupted: "the Wizard was interrupted",
  shutdown: "the Minecraft server stopped",
};

/** One reason code or sentence as words. */
export function reasonText(code: string | undefined): string {
  if (!code) return "it couldn't happen right now";
  const known = REASONS[code];
  if (known) return known;
  // The loot crate rejects with a sentence: use it, minus a final full stop.
  if (/\s/.test(code)) return code.trim().replace(/[.!]+$/, "");
  return "it couldn't happen right now";
}

/** Why a trigger's outcome refunded the redeem. */
export function outcomeReason(outcome: TriggerOutcome): string {
  if (!outcome.sent) return reasonText(outcome.refused);
  if (outcome.status === "rejected") return reasonText(outcome.message);
  return reasonText(outcome.status);
}

/** The chat line for a refund. Twitch allows 500 characters. */
export function refundChatMessage(viewer: string, rewardTitle: string, reason: string): string {
  return `@${viewer} your "${rewardTitle}" redeem was refunded: ${reason}.`.slice(0, 500);
}

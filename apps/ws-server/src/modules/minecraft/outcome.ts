import { DEFERRED_ACTIONS, type MinecraftActionKey } from "@repo/schemas/minecraft/actions";
import type { ActionResultStatus } from "@repo/schemas/minecraft/bridge";

// What a trigger's outcome means for the channel-point redeem behind it.
//
// - fulfill:      it ran.
// - await_events: accepted, but the effect comes later (door scares, mimic,
//                 minion); settle the redeem from the follow-up events.
// - refund:       it certainly did not run.
// - hold:         we can't tell (timeout, connection lost after sending).
//                 Don't refund and don't retry: the action may have run, and
//                 a retry could run it twice. Leave it for a person.

export type RedeemHandling = "fulfill" | "await_events" | "refund" | "hold";

/** Why a trigger was never sent. Each one means the action didn't run. */
export type RefuseReason =
  /** Failed our own strict schema: a bug on our side, not the viewer's. */
  | "invalid_trigger"
  | "not_connected"
  /** Connected, but no hello yet. */
  | "not_ready"
  /** Not in the server's hello list. */
  | "unsupported_action"
  | "player_offline"
  /** The player is in their rift, their hideout from redeems. */
  | "in_rift";

export type TriggerOutcome =
  | { sent: false; refused: RefuseReason; redeem: "refund" }
  | { sent: true; requestId: string; status: ActionResultStatus; message?: string; redeem: RedeemHandling }
  /** The mod answered `error` instead of a result: it never ran the trigger. */
  | { sent: true; requestId: string; status: "mod_error"; code: string; redeem: "refund" }
  | { sent: true; requestId: string; status: "timeout" | "disconnected"; redeem: "hold" };

export function redeemHandlingFor(action: MinecraftActionKey, status: ActionResultStatus): RedeemHandling {
  if (status !== "ok") return "refund";
  return DEFERRED_ACTIONS.has(action) ? "await_events" : "fulfill";
}

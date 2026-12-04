import { ChannelPointsCustomRewardRedemptionAddEventSchema } from "@repo/schemas/eventsub/channel-points";
import { AVATAR_ACTIONS } from "@repo/schemas/minecraft/actions";
import { rewardTrigger } from "@repo/schemas/minecraft/rewards";
import type { RedemptionSettleStatus } from "@repo/twitch-api";
import type { MinecraftBridge } from "./bridge";
import type { TriggerOutcome } from "./outcome";
import { outcomeReason, reasonText, refundChatMessage } from "./refund-reasons";
import { describeTwitchError, rowConfig, type ChannelPointsApiFactory } from "./rewards";
import type { RewardsStore } from "./rewards-store";
import type { AvatarLookup } from "./viewer-avatar";

// A viewer redeemed one of our rewards: run its action on the streamer's
// linked player, then settle the redemption from the outcome. Fulfilled when
// it ran, canceled (points back) when it certainly didn't, left in the queue
// when we can't tell. Deferred actions (door scares, mimic, minion) are
// settled from the mod's follow-up event that carries the trigger's
// request_id. Those waits live in memory, so a restart leaves them in the
// queue for the streamer.

export const REDEMPTION_ADD = "channel.channel_points_custom_reward_redemption.add";

/** What happened to one redemption, for the dev console. */
export interface RedemptionEvent {
  serverId: string;
  at: string;
  redemptionId: string;
  rewardTitle: string;
  action: string;
  viewer: string;
  userInput?: string;
  stage: "received" | "triggered" | "waiting" | "settled" | "held" | "unsettleable" | "error";
  outcome?: TriggerOutcome;
  settle?: RedemptionSettleStatus;
  /** Why it was refunded, in words. */
  reason?: string;
  /** Set when the refund was said in Twitch chat. */
  announced?: boolean;
  detail?: string;
}

/** Sends a line in a channel's Twitch chat as the StreamWizard bot. TwitchChatClient fits. */
export type ChatSenderFactory = (broadcasterId: string) => { sendMessage(args: { message: string }): Promise<unknown> };

/** Follow-up events that settle a deferred action, by type. */
const SETTLES: Record<string, RedemptionSettleStatus> = {
  "action.fired": "FULFILLED",
  "control.started": "FULFILLED",
  "control.extended": "FULFILLED",
  "control.rejected": "CANCELED",
  "trap.triggered": "FULFILLED",
  // The trap never sprang, so the viewer gets their points back.
  "trap.expired": "CANCELED",
  // Settled by data.completed below: he answered, or he gave up (refund).
  "wizard.done": "FULFILLED",
};

/** Deferred redemptions we remember at most; the oldest are left in the queue. */
const MAX_WAITING = 1000;

interface Waiting {
  serverId: string;
  broadcasterId: string;
  rewardId: string;
  announceRefunds: boolean;
  base: Omit<RedemptionEvent, "at" | "stage">;
}

/** A refund's reason, and whether to say it in chat. */
interface Refund {
  reason: string;
  announce: boolean;
}

export function createRedemptionHandler(deps: {
  bridge: MinecraftBridge;
  store: Pick<RewardsStore, "instanceByTwitchId" | "linkByUser">;
  twitch: ChannelPointsApiFactory;
  chat?: ChatSenderFactory;
  /** The redeemer's profile picture, for the actions in AVATAR_ACTIONS. Off when missing. */
  avatar?: AvatarLookup;
  log: (message: string) => void;
}) {
  const listeners = new Set<(event: RedemptionEvent) => void>();
  const waiting = new Map<string, Waiting>();

  function emit(base: Omit<RedemptionEvent, "at" | "stage">, stage: RedemptionEvent["stage"], extra: Partial<RedemptionEvent> = {}): void {
    const event: RedemptionEvent = { ...base, at: new Date().toISOString(), stage, ...extra };
    deps.log(`[minecraft] redemption ${stage} reward="${event.rewardTitle}" viewer=${event.viewer}${event.settle ? ` settle=${event.settle}` : ""}${event.reason ? ` reason="${event.reason}"` : ""}${event.announced ? " announced" : ""}${event.detail ? ` (${event.detail})` : ""}`);
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // A listener is a dev console; it never breaks redemptions.
      }
    }
  }

  async function settle(
    broadcasterId: string,
    rewardId: string,
    base: Omit<RedemptionEvent, "at" | "stage">,
    status: RedemptionSettleStatus,
    outcome?: TriggerOutcome,
    refund?: Refund,
  ): Promise<void> {
    const reason = refund?.reason;
    try {
      await deps.twitch(broadcasterId).settleRedemption(rewardId, base.redemptionId, status);
    } catch (err) {
      emit(base, "error", { settle: status, outcome, reason, detail: `settling failed: ${describeTwitchError(err).message}` });
      return;
    }
    if (status !== "CANCELED" || !refund?.announce || !deps.chat) {
      emit(base, "settled", { settle: status, outcome, reason });
      return;
    }
    // Refunded: tell the viewer why. A failed message doesn't undo the refund.
    try {
      await deps.chat(broadcasterId).sendMessage({ message: refundChatMessage(base.viewer, base.rewardTitle, refund.reason) });
      emit(base, "settled", { settle: status, outcome, reason, announced: true });
    } catch (err) {
      emit(base, "settled", { settle: status, outcome, reason, announced: false, detail: `chat message failed: ${describeTwitchError(err).message}` });
    }
  }

  // Deferred actions settle on their follow-up event.
  deps.bridge.tap((event) => {
    if (event.kind !== "in" || waiting.size === 0) return;
    let msg: { type?: unknown; request_id?: unknown; data?: { request_id?: unknown; reason?: unknown; completed?: unknown } };
    try {
      msg = JSON.parse(event.raw);
    } catch {
      return;
    }
    let status = typeof msg.type === "string" ? SETTLES[msg.type] : undefined;
    if (msg.type === "wizard.done" && msg.data?.completed !== true) status = "CANCELED";
    const requestId = msg.request_id ?? msg.data?.request_id;
    if (!status || typeof requestId !== "string") return;
    const entry = waiting.get(requestId);
    if (!entry || entry.serverId !== event.serverId) return;
    waiting.delete(requestId);
    const code = msg.type === "trap.expired" ? "trap_expired" : typeof msg.data?.reason === "string" ? msg.data.reason : undefined;
    const refund = status === "CANCELED" ? { reason: reasonText(code), announce: entry.announceRefunds } : undefined;
    void settle(entry.broadcasterId, entry.rewardId, entry.base, status, undefined, refund).catch(() => {});
  });

  return {
    /** Watch every redemption we handle. Returns the unsubscribe. */
    listen(listener: (event: RedemptionEvent) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** One channel-point redemption from the bot. Rewards that aren't ours are ignored. */
    async handle(userId: string, payload: unknown): Promise<void> {
      const parsed = ChannelPointsCustomRewardRedemptionAddEventSchema.safeParse(payload);
      if (!parsed.success) return;
      const redemption = parsed.data;
      // One of our copies, on this streamer's own channel: run it on their player.
      const found = await deps.store.instanceByTwitchId(redemption.reward.id);
      if (!found || found.instance.userId !== userId) return;
      const reward = found.reward;

      const base = {
        serverId: reward.server_id,
        redemptionId: redemption.id,
        rewardTitle: reward.title,
        action: reward.action,
        viewer: redemption.user_name,
        ...(redemption.user_input ? { userInput: redemption.user_input } : {}),
      };
      const broadcasterId = redemption.broadcaster_user_id;
      // Skip-queue rewards arrive fulfilled already: run them, but there is nothing to settle.
      const canSettle = redemption.status === "unfulfilled";
      emit(base, "received");

      const link = await deps.store.linkByUser(reward.server_id, userId);
      if (!link) {
        if (canSettle) await settle(broadcasterId, redemption.reward.id, base, "CANCELED", undefined, { reason: reasonText("no_player"), announce: false });
        else emit(base, "unsettleable", { detail: "no player linked" });
        return;
      }

      const trigger = rewardTrigger(
        rowConfig(reward),
        { user_id: redemption.user_id, user_login: redemption.user_login, user_name: redemption.user_name, user_input: redemption.user_input },
        { player_uuid: link.playerUuid, streamer_id: broadcasterId },
      );
      if (deps.avatar && AVATAR_ACTIONS.has(trigger.action)) {
        const avatar = await deps.avatar(redemption.user_id).catch(() => undefined);
        if (avatar) trigger.viewer_avatar = avatar;
      }
      const outcome = await deps.bridge.trigger(reward.server_id, trigger);
      emit(base, "triggered", { outcome });

      if (!canSettle) {
        emit(base, "unsettleable", { outcome, detail: "the reward skips the request queue" });
        return;
      }
      switch (outcome.redeem) {
        case "fulfill":
          return settle(broadcasterId, redemption.reward.id, base, "FULFILLED", outcome);
        case "refund":
          return settle(broadcasterId, redemption.reward.id, base, "CANCELED", outcome, { reason: outcomeReason(outcome), announce: link.announceRefunds });
        case "hold":
          emit(base, "held", { outcome, detail: "can't tell whether it ran; left in the queue" });
          return;
        case "await_events":
          if (outcome.sent) {
            waiting.set(outcome.requestId, { serverId: reward.server_id, broadcasterId, rewardId: redemption.reward.id, announceRefunds: link.announceRefunds, base });
            if (waiting.size > MAX_WAITING) {
              const oldest = waiting.keys().next().value;
              if (oldest !== undefined) waiting.delete(oldest);
            }
          }
          emit(base, "waiting", { outcome, detail: "settles when the mod reports it fired" });
          return;
      }
    },
  };
}

export type RedemptionHandler = ReturnType<typeof createRedemptionHandler>;

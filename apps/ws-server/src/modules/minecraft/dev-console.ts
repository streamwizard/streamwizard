import type { ServerWebSocket } from "bun";
import { z } from "zod";
import { actionTriggerSchema } from "@repo/schemas/minecraft/actions";
import type { ConnectionData } from "@/types/connections";
import { type BridgeTapEvent, type MinecraftBridge, type TriggerRequest } from "./bridge";
import type { Pack } from "./packs-store";
import type { RedemptionEvent, RedemptionHandler } from "./redemptions";
import type { RiftPause, RiftPauseEvent } from "./rift-pause";
import type { RotationEvent, RotationService, RotationView } from "./rotation";
import type { WizardDirector, WizardEvent } from "./wizard/director";
import type { VillagerChatDirector, VillagerEvent } from "./villagers/director";
import { canManageRewards, RewardError, type RewardsService } from "./rewards";
import type { PlayerLink } from "./rewards-store";

// role=minecraft-dev: a browser test console for one Minecraft server (dev
// only, see MINECRAFT_DEV_CONSOLE). It authenticates with that server's own
// key, sees every frame to and from the server, sends triggers through the
// real bridge, and manages the server's channel-point rewards, packs and
// rotation, which every streamer linked to the server shares. It can't create
// a link: that needs the account holder's consent, so links come from the
// database (later from the streamer's own, signed-in dashboard), never from a
// server key.
//
// Console → ws-server (`req` is echoed on the reply):
//   { type: "trigger", id?, request: { action, player_uuid, viewer_name?, streamer_id?, metadata? } }
//   { type: "state" }
//   { type: "streamers.list", req? }
//   { type: "link.settings", req?, user_id, announce_refunds?, announce_packs? }   (what the bot says in that streamer's chat)
//   { type: "rewards.list", req? }
//   { type: "rewards.save", req?, id?, reward }         (reward: @repo/schemas/minecraft/rewards config)
//   { type: "rewards.rotation", req?, id, in_rotation }
//   { type: "rewards.delete", req?, id }
//   { type: "rewards.sync", req? }                      (push every reward to every channel)
//   { type: "packs.list", req? }
//   { type: "packs.save", req?, id?, name, duration_minutes, reward_ids }
//   { type: "packs.delete", req?, id }
//   { type: "packs.reorder", req?, ids }
//   { type: "rotation.start", req? }                    (every streamer gets a new random pack)
//   { type: "rotation.next", req? }
//   { type: "rotation.stop", req? }
//   { type: "villagers.chat", req?, chatter, text, user_id? }  (a fake Twitch chat line of a streamer in a village; default: the first one)
// ws-server → console:
//   { type: "welcome", server_id, connected, state }
//   { type: "server", event: "connect" | "disconnect" }
//   { type: "frame", direction: "in" | "out", at, message }   (message is the raw text if it wasn't JSON)
//   { type: "state", state }
//   { type: "outcome", id, outcome }
//   { type: "invalid", id, issues }                           (the trigger failed the strict schema; not sent)
//   { type: "streamers", req, streamers }
//   { type: "rewards", req, rewards, instances, streamers }   (instances: which channel has a copy of which reward)
//   { type: "reward", req, reward, errors }                   (after save or rotation; errors: "login: message" per channel)
//   { type: "reward.deleted", req, id, errors }               (errors: kept, a channel refused)
//   { type: "synced", req, errors }
//   { type: "redemption", event }                             (a real channel-point redeem on this server)
//   { type: "rift.pause", event }                             (a streamer's copies paused or unpaused by their rift)
//   { type: "packs", req, packs, rotation }                   (after any packs.* or rotation.*)
//   { type: "rotation.event", event }                         (a pack went live, the rotation stopped, ...)
//   { type: "wizard", event }                                 (a step of a Wizard visit: asked, answered, speaking, ...)
//   { type: "wizard.status", status }                         (on connect: whether he can answer and speak)
//   { type: "villager", event }                               (villager chat: queued, spoken, done, skipped, presence)
//   { type: "villagers.status", status }                      (on connect: voice, budget, villages)
//   { type: "error", req?, message }

const req = z.string().max(64).optional();
const id = z.string().uuid();

const consoleMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("trigger"), id: z.string().max(64).optional(), request: z.record(z.string(), z.unknown()) }),
  z.object({ type: z.literal("state") }),
  z.object({ type: z.literal("streamers.list"), req }),
  z.object({ type: z.literal("link.settings"), req, user_id: id, announce_refunds: z.boolean().optional(), announce_packs: z.boolean().optional() }),
  z.object({ type: z.literal("rewards.list"), req }),
  z.object({ type: z.literal("rewards.save"), req, id: id.optional(), reward: z.unknown() }),
  z.object({ type: z.literal("rewards.rotation"), req, id, in_rotation: z.boolean() }),
  z.object({ type: z.literal("rewards.delete"), req, id }),
  z.object({ type: z.literal("rewards.sync"), req }),
  z.object({ type: z.literal("packs.list"), req }),
  z.object({ type: z.literal("packs.save"), req, id: id.optional(), name: z.string().max(200), duration_minutes: z.number(), reward_ids: z.array(id).max(50) }),
  z.object({ type: z.literal("packs.delete"), req, id }),
  z.object({ type: z.literal("packs.reorder"), req, ids: z.array(id).max(100) }),
  z.object({ type: z.literal("rotation.start"), req, pack_id: id.optional() }),
  z.object({ type: z.literal("rotation.next"), req }),
  z.object({ type: z.literal("rotation.stop"), req }),
  z.object({ type: z.literal("villagers.chat"), req, chatter: z.string().min(1).max(25), text: z.string().min(1).max(500), user_id: id.optional() }),
]);
type ConsoleMessage = z.infer<typeof consoleMessageSchema>;

type DevSocket = Pick<ServerWebSocket<ConnectionData>, "send" | "data">;

/** Sets, maps and all: the bridge's state for one server as plain JSON. */
export function stateSnapshot(bridge: MinecraftBridge, serverId: string) {
  const state = bridge.state(serverId);
  if (!state) return null;
  return {
    ready: state.ready,
    plugin_version: state.pluginVersion ?? null,
    server_version: state.serverVersion ?? null,
    actions: [...state.actions].sort(),
    online: [...state.online].map(([uuid, name]) => ({ uuid, name })),
    in_rift: [...state.inRift],
    minions: [...state.minions].map(([viewerId, minion]) => ({ viewer_id: viewerId, ...minion })),
    traps: [...state.traps].map(([key, trap]) => ({ key, ...trap })),
  };
}

function linkJson(link: PlayerLink) {
  return {
    user_id: link.userId,
    can_manage: canManageRewards(link),
    player_uuid: link.playerUuid,
    player_name: link.playerName,
    twitch_user_id: link.twitchUserId,
    twitch_login: link.twitchLogin,
    announce_refunds: link.announceRefunds,
    announce_packs: link.announcePacks,
  };
}

function packsJson(req: string | undefined, result: { packs: Pack[]; rotation: RotationView }) {
  return {
    type: "packs",
    req,
    packs: result.packs.map((p) => ({ id: p.id, name: p.name, duration_minutes: p.durationMinutes, position: p.position, reward_ids: p.rewardIds })),
    rotation: result.rotation,
  };
}

export function createDevConsole(
  bridge: MinecraftBridge,
  extras: { rewards?: RewardsService; redemptions?: RedemptionHandler; riftPause?: RiftPause; rotation?: RotationService; wizard?: WizardDirector; villagers?: VillagerChatDirector } = {},
) {
  const unsubscribes = new WeakMap<object, Array<() => void>>();

  function send(ws: DevSocket, payload: unknown): void {
    ws.send(JSON.stringify(payload));
  }

  function sendState(ws: DevSocket, serverId: string): void {
    send(ws, { type: "state", state: stateSnapshot(bridge, serverId) });
  }

  function onTap(ws: DevSocket, serverId: string, event: BridgeTapEvent): void {
    if (event.serverId !== serverId) return;
    const at = new Date().toISOString();
    switch (event.kind) {
      case "connect":
      case "disconnect":
        send(ws, { type: "server", event: event.kind });
        sendState(ws, serverId);
        return;
      case "in": {
        // Microphone audio: five frames a second per speaker, never worth showing (the feed shows the text)
        if (event.raw.includes('"wizard.hear"')) return;
        let message: unknown = event.raw;
        try {
          message = JSON.parse(event.raw);
        } catch {
          // Not JSON: show the text as it came.
        }
        send(ws, { type: "frame", direction: "in", at, message });
        // The bridge applies the frame right after the tap, so read the state on the next tick.
        queueMicrotask(() => sendState(ws, serverId));
        return;
      }
      case "out":
        send(ws, { type: "frame", direction: "out", at, message: event.message });
        return;
    }
  }

  function trigger(ws: DevSocket, serverId: string, msg: Extract<ConsoleMessage, { type: "trigger" }>): void {
    // The bridge adds type and request_id; check the rest here so the console gets the reasons.
    const { type: _type, request_id: _requestId, v: _v, ...request } = msg.request;
    const check = actionTriggerSchema.safeParse({ ...request, type: "action.trigger" });
    if (!check.success) {
      send(ws, { type: "invalid", id: msg.id, issues: z.prettifyError(check.error) });
      return;
    }
    void bridge.trigger(serverId, request as TriggerRequest).then((outcome) => {
      send(ws, { type: "outcome", id: msg.id, outcome });
    });
  }

  async function rewardsMessage(ws: DevSocket, serverId: string, rewards: RewardsService, msg: Exclude<ConsoleMessage, { type: "trigger" | "state" }>): Promise<void> {
    try {
      switch (msg.type) {
        case "streamers.list": {
          send(ws, { type: "streamers", req: msg.req, streamers: (await rewards.streamers(serverId)).map(linkJson) });
          return;
        }
        case "link.settings": {
          await rewards.setLinkSettings(serverId, msg.user_id, { announceRefunds: msg.announce_refunds, announcePacks: msg.announce_packs });
          send(ws, { type: "streamers", req: msg.req, streamers: (await rewards.streamers(serverId)).map(linkJson) });
          return;
        }
        case "rewards.list": {
          const result = await rewards.list(serverId);
          send(ws, {
            type: "rewards",
            req: msg.req,
            rewards: result.rewards,
            instances: result.instances.map((i) => ({ reward_id: i.rewardId, user_id: i.userId })),
            streamers: result.streamers.map(linkJson),
          });
          return;
        }
        case "rewards.save": {
          const result = await rewards.save(serverId, msg.id ?? null, msg.reward);
          send(ws, { type: "reward", req: msg.req, reward: result.reward, errors: result.errors });
          return;
        }
        case "rewards.rotation": {
          const result = await rewards.setRotation(serverId, msg.id, msg.in_rotation);
          send(ws, { type: "reward", req: msg.req, reward: result.reward, errors: result.errors });
          return;
        }
        case "rewards.delete": {
          const result = await rewards.remove(serverId, msg.id);
          send(ws, { type: "reward.deleted", req: msg.req, id: msg.id, errors: result.errors });
          return;
        }
        case "rewards.sync": {
          const result = await rewards.sync(serverId);
          send(ws, { type: "synced", req: msg.req, errors: result.errors });
          return;
        }
        default: {
          const rotation = extras.rotation;
          if (!rotation) throw new RewardError("Packs aren't available on this ws-server.");
          const result =
            msg.type === "packs.list" ? await rotation.list(serverId)
            : msg.type === "packs.save" ? await rotation.savePack(serverId, msg.id ?? null, msg)
            : msg.type === "packs.delete" ? await rotation.deletePack(serverId, msg.id)
            : msg.type === "packs.reorder" ? await rotation.reorder(serverId, msg.ids)
            : msg.type === "rotation.start" ? await rotation.start(serverId)
            : msg.type === "rotation.next" ? await rotation.next(serverId)
            : await rotation.stop(serverId);
          send(ws, packsJson(msg.req, result));
          return;
        }
      }
    } catch (err) {
      if (!(err instanceof RewardError)) console.error(`[minecraft-dev] ${msg.type} failed:`, err);
      send(ws, { type: "error", req: msg.req, message: err instanceof Error ? err.message : String(err) });
    }
  }

  /** A made-up Twitch chat line, as the bot would route it, from a streamer who stands in a village. */
  function fakeChat(ws: DevSocket, serverId: string, msg: Extract<ConsoleMessage, { type: "villagers.chat" }>): void {
    const villagers = extras.villagers;
    if (!villagers) return send(ws, { type: "error", req: msg.req, message: "Villager chat isn't available on this ws-server." });
    const streamers = villagers.presentStreamers(serverId);
    const link = msg.user_id ? streamers.find((s) => s.userId === msg.user_id) : streamers[0];
    if (!link) return send(ws, { type: "error", req: msg.req, message: "No linked streamer stands in a village (or their link is still being read)." });
    const chatterId = `dev-${msg.chatter.toLowerCase()}`;
    villagers.chat(link.userId, "channel.chat.message", {
      broadcaster_user_id: link.twitchUserId,
      chatter_user_id: chatterId,
      chatter_user_login: msg.chatter.toLowerCase(),
      chatter_user_name: msg.chatter,
      message_id: crypto.randomUUID(),
      message: { text: msg.text, fragments: [{ type: "text", text: msg.text }] },
    });
    send(ws, { type: "villagers.status", status: villagers.status(serverId) });
  }

  return {
    open(ws: DevSocket): void {
      const serverId = ws.data.minecraftServerId;
      if (!serverId) return;
      const subs = [bridge.tap((event) => onTap(ws, serverId, event))];
      if (extras.redemptions) {
        subs.push(extras.redemptions.listen((event: RedemptionEvent) => {
          if (event.serverId === serverId) send(ws, { type: "redemption", event });
        }));
      }
      if (extras.riftPause) {
        subs.push(extras.riftPause.listen((event: RiftPauseEvent) => {
          if (event.serverId === serverId) send(ws, { type: "rift.pause", event });
        }));
      }
      if (extras.rotation) {
        subs.push(extras.rotation.listen((event: RotationEvent) => {
          if (event.serverId === serverId) send(ws, { type: "rotation.event", event });
        }));
      }
      if (extras.wizard) {
        subs.push(extras.wizard.listen((event: WizardEvent) => {
          if (event.serverId === serverId) send(ws, { type: "wizard", event });
        }));
      }
      if (extras.villagers) {
        subs.push(extras.villagers.listen((event: VillagerEvent) => {
          if (event.serverId === serverId) send(ws, { type: "villager", event });
        }));
      }
      unsubscribes.set(ws, subs);
      send(ws, { type: "welcome", server_id: serverId, connected: bridge.connected(serverId), state: stateSnapshot(bridge, serverId) });
      if (extras.wizard) send(ws, { type: "wizard.status", status: extras.wizard.status() });
      if (extras.villagers) send(ws, { type: "villagers.status", status: extras.villagers.status(serverId) });
      console.log(`[minecraft-dev] console connected server=${serverId}`);
    },

    message(ws: DevSocket, raw: string): void {
      const serverId = ws.data.minecraftServerId;
      if (!serverId) return;
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        send(ws, { type: "error", message: "Not JSON" });
        return;
      }
      const parsed = consoleMessageSchema.safeParse(json);
      if (!parsed.success) {
        send(ws, { type: "error", req: (json as { req?: unknown })?.req, message: z.prettifyError(parsed.error) });
        return;
      }
      const msg = parsed.data;
      if (msg.type === "state") {
        sendState(ws, serverId);
        return;
      }
      if (msg.type === "trigger") {
        trigger(ws, serverId, msg);
        return;
      }
      if (msg.type === "villagers.chat") {
        fakeChat(ws, serverId, msg);
        return;
      }
      if (!extras.rewards) {
        send(ws, { type: "error", req: msg.req, message: "Rewards aren't available on this ws-server." });
        return;
      }
      void rewardsMessage(ws, serverId, extras.rewards, msg);
    },

    close(ws: DevSocket): void {
      for (const unsubscribe of unsubscribes.get(ws) ?? []) unsubscribe();
      unsubscribes.delete(ws);
      console.log(`[minecraft-dev] console disconnected server=${ws.data.minecraftServerId ?? "-"}`);
    },
  };
}

// The live instance is in channel-points.ts, with the rest of the live wiring.

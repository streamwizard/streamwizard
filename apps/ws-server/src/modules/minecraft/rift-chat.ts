import type { MinecraftBridge, OtherMessage } from "./bridge";
import type { PlayerLink, RewardsStore } from "./rewards-store";
import { chatLine, chatRemoval } from "./villagers/filter";

// Rift sky chat: while a streamer is in their rift (their hideout from redeems), the lines of their Twitch chat
// float on a board in the sky above their island (mod rift/RiftSkyChat). Every line that passes the villager chat
// filter is sent as it comes (bots, !commands, links and emote-only lines are skipped; the streamer's own lines are
// shown); moderation that removes chat removes it from the sky too. Nothing is queued: a line said while the
// streamer is outside their rift is simply not shown.

/** How long a player's link stays cached before it is read again. */
const LINK_TTL_MS = 5 * 60_000;

const COLOR = /^#[0-9a-fA-F]{6}$/;

export function createRiftChat(deps: {
  bridge: Pick<MinecraftBridge, "send" | "tap" | "state">;
  links: Pick<RewardsStore, "linkByPlayer">;
  enabled: boolean;
  now: () => number;
  log: (message: string) => void;
}) {
  /** Servers we have heard from (and not seen disconnect). */
  const servers = new Set<string>();
  const linkCache = new Map<string, { link: PlayerLink | null; at: number }>();

  /** The link of a player if known now; reads it in the background when it isn't (or is old). */
  function linkOf(serverId: string, uuid: string): PlayerLink | null {
    const key = `${serverId}|${uuid}`;
    const cached = linkCache.get(key);
    if (!cached || deps.now() - cached.at > LINK_TTL_MS) {
      // Keep the old answer meanwhile; mark it read now so one lookup runs at a time
      linkCache.set(key, { link: cached?.link ?? null, at: deps.now() });
      void deps.links
        .linkByPlayer(serverId, uuid)
        .then((link) => linkCache.set(key, { link, at: deps.now() }))
        .catch((err) => deps.log(`[rift-chat] link of ${uuid} not read: ${err instanceof Error ? err.message : String(err)}`));
    }
    return cached?.link ?? null;
  }

  /** Where streamer `userId` is in their rift right now: server and player uuid, one per server. */
  function inRift(userId: string): Array<{ serverId: string; uuid: string }> {
    const found: Array<{ serverId: string; uuid: string }> = [];
    for (const serverId of servers) {
      const state = deps.bridge.state(serverId);
      if (!state?.ready) continue;
      for (const uuid of state.inRift) {
        if (!state.online.has(uuid)) continue;
        if (linkOf(serverId, uuid)?.userId === userId) found.push({ serverId, uuid });
      }
    }
    return found;
  }

  deps.bridge.tap((event) => {
    if (event.kind === "disconnect") {
      servers.delete(event.serverId);
      return;
    }
    if (event.kind === "connect") {
      servers.add(event.serverId);
      return;
    }
    if (event.kind !== "in") return;
    servers.add(event.serverId);
    // Warm the link of a player entering a rift, so their first chat line already finds them
    if (!event.raw.includes('"rift.enter"')) return;
    try {
      const msg = JSON.parse(event.raw) as { type?: unknown; player?: { uuid?: unknown } };
      if (msg.type === "rift.enter" && typeof msg.player?.uuid === "string") linkOf(event.serverId, msg.player.uuid.toLowerCase());
    } catch {
      // not ours to judge
    }
  });

  return {
    /** A Twitch chat event of streamer `userId` (channel.chat.message, or a moderation event that removes lines). */
    chat(userId: string, type: string, payload: unknown): void {
      if (!deps.enabled) return;
      const removal = chatRemoval(type, payload);
      const line = removal ? null : chatLine(payload);
      if (!removal && !line) return;
      for (const { serverId, uuid } of inRift(userId)) {
        let message: OtherMessage;
        if (removal) {
          message = {
            type: "rift.chat_remove",
            player_uuid: uuid,
            ...(removal.kind === "message" ? { message_id: removal.id } : removal.kind === "user" ? { chatter_id: removal.userId } : {}),
          };
        } else if (line) {
          const color = (payload as { color?: unknown } | null)?.color;
          message = {
            type: "rift.chat",
            player_uuid: uuid,
            message_id: line.id,
            chatter_id: line.chatterId,
            chatter: line.chatter,
            ...(typeof color === "string" && COLOR.test(color) ? { color } : {}),
            text: line.text,
          };
        } else {
          continue;
        }
        if (!deps.bridge.send(serverId, message)) deps.log(`[rift-chat] ${message.type} not sent server=${serverId} player=${uuid}`);
      }
    },
  };
}

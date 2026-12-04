import { describe, expect, test } from "bun:test";
import { backendToModSchema } from "@repo/schemas/minecraft/bridge";
import type { BridgeTap, OtherMessage } from "./bridge";
import type { PlayerLink } from "./rewards-store";
import { createRiftChat } from "./rift-chat";
import { createServerState, type MinecraftServerState } from "./state";
import { GUEST, JOCHEM } from "./test-fakes";

const TS = "2026-11-17T12:00:00.000Z";

function message(text: string, extra: Record<string, unknown> = {}) {
  return {
    broadcaster_user_id: JOCHEM.twitchUserId,
    broadcaster_user_login: "jochemwhite",
    broadcaster_user_name: "Jochemwhite",
    chatter_user_id: "900",
    chatter_user_login: "kaasboer",
    chatter_user_name: "KaasBoer",
    message_id: "m-1",
    message: { text, fragments: [{ type: "text", text }] },
    color: "#1E90FF",
    badges: [],
    message_type: "text",
    ...extra,
  };
}

function harness(links: PlayerLink[] = [JOCHEM, GUEST]) {
  const taps: BridgeTap[] = [];
  const sent: Array<{ serverId: string; msg: OtherMessage }> = [];
  const state: MinecraftServerState = createServerState();
  state.ready = true;
  const riftChat = createRiftChat({
    bridge: {
      send(serverId: string, msg: OtherMessage) {
        // What we send must be valid for the mod
        expect(backendToModSchema.safeParse(msg).success).toBe(true);
        sent.push({ serverId, msg });
        return true;
      },
      tap(listener: BridgeTap) {
        taps.push(listener);
        return () => {};
      },
      state: (serverId: string) => (serverId === "smp" ? state : undefined),
    },
    links: { linkByPlayer: async (_s, uuid) => links.find((l) => l.playerUuid === uuid.toLowerCase()) ?? null },
    enabled: true,
    now: () => Date.parse(TS),
    log: () => {},
  });
  const frame = (msg: Record<string, unknown>) => {
    for (const tap of taps) tap({ kind: "in", serverId: "smp", raw: JSON.stringify({ v: 1, timestamp: TS, ...msg }) });
  };
  /** The player is online and enters their rift (and their link is read). */
  const enter = async (link: PlayerLink) => {
    const uuid = link.playerUuid!;
    state.online.set(uuid, link.playerName ?? uuid);
    state.inRift.add(uuid);
    frame({ type: "rift.enter", player: { uuid: link.playerUuid, name: link.playerName } });
    await Promise.resolve();
    await Promise.resolve();
  };
  return { riftChat, sent, state, enter };
}

describe("rift sky chat", () => {
  test("a line of a streamer in their rift goes to their rift, with the chatter's colour", async () => {
    const h = harness();
    await h.enter(JOCHEM);
    h.riftChat.chat(JOCHEM.userId, "channel.chat.message", message("hallo rift"));
    expect(h.sent).toEqual([
      {
        serverId: "smp",
        msg: {
          type: "rift.chat",
          player_uuid: JOCHEM.playerUuid!,
          message_id: "m-1",
          chatter_id: "900",
          chatter: "KaasBoer",
          color: "#1E90FF",
          text: "hallo rift",
        },
      },
    ]);
  });

  test("the streamer's own lines are shown too", async () => {
    const h = harness();
    await h.enter(JOCHEM);
    h.riftChat.chat(JOCHEM.userId, "channel.chat.message", message("ik ben het", { chatter_user_id: JOCHEM.twitchUserId, chatter_user_login: "jochemwhite", chatter_user_name: "Jochemwhite" }));
    expect(h.sent.map((s) => s.msg.type)).toEqual(["rift.chat"]);
  });

  test("nothing is sent while the streamer is outside their rift, offline, or for another streamer", async () => {
    const h = harness();
    h.riftChat.chat(JOCHEM.userId, "channel.chat.message", message("niet in de rift"));
    await h.enter(GUEST);
    h.riftChat.chat(JOCHEM.userId, "channel.chat.message", message("andere streamer"));
    await h.enter(JOCHEM);
    h.state.online.delete(JOCHEM.playerUuid!);
    h.riftChat.chat(JOCHEM.userId, "channel.chat.message", message("offline"));
    expect(h.sent).toEqual([]);
  });

  test("filtered lines are not sent; a missing colour is left out", async () => {
    const h = harness();
    await h.enter(JOCHEM);
    h.riftChat.chat(JOCHEM.userId, "channel.chat.message", message("!discord"));
    h.riftChat.chat(JOCHEM.userId, "channel.chat.message", message("kijk https://evil.example/x"));
    h.riftChat.chat(JOCHEM.userId, "channel.chat.message", message("hoi", { chatter_user_login: "Nightbot" }));
    h.riftChat.chat(JOCHEM.userId, "channel.chat.message", message("hoi", { color: "" }));
    expect(h.sent.map((s) => s.msg)).toEqual([
      { type: "rift.chat", player_uuid: JOCHEM.playerUuid!, message_id: "m-1", chatter_id: "900", chatter: "KaasBoer", text: "hoi" },
    ]);
  });

  test("moderation removes lines from the sky", async () => {
    const h = harness();
    await h.enter(JOCHEM);
    h.riftChat.chat(JOCHEM.userId, "channel.chat.message_delete", { message_id: "m-1" });
    h.riftChat.chat(JOCHEM.userId, "channel.chat.clear_user_messages", { target_user_id: "900", target_user_login: "kaasboer" });
    h.riftChat.chat(JOCHEM.userId, "channel.chat.clear", {});
    expect(h.sent.map((s) => s.msg)).toEqual([
      { type: "rift.chat_remove", player_uuid: JOCHEM.playerUuid!, message_id: "m-1" },
      { type: "rift.chat_remove", player_uuid: JOCHEM.playerUuid!, chatter_id: "900" },
      { type: "rift.chat_remove", player_uuid: JOCHEM.playerUuid },
    ]);
  });
});

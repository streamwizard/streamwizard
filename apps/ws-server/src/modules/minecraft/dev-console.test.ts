import { describe, expect, test } from "bun:test";
import type { ConnectionData } from "@/types/connections";
import { createMinecraftBridge, type MinecraftSocket } from "./bridge";
import { createDevConsole } from "./dev-console";

const STREAMER = { uuid: "069a79f4-44e9-4726-a5be-fca90e38aaf5", name: "Notch" };
const TS = "2026-11-13T09:41:07.123Z";

function setup() {
  let nextId = 1;
  const bridge = createMinecraftBridge({
    resultTimeoutMs: 60_000,
    newRequestId: () => `req-${nextId++}`,
    now: () => 1_000_000,
    log: () => {},
  });
  const modSent: Record<string, unknown>[] = [];
  const mod: MinecraftSocket = {
    send: (data: string) => {
      modSent.push(JSON.parse(data));
      return data.length;
    },
    close: () => {},
  };
  const fromMod = (msg: Record<string, unknown>) => bridge.handleMessage("smp", mod, JSON.stringify({ v: 1, timestamp: TS, ...msg }));

  const received: Record<string, unknown>[] = [];
  const page = {
    data: { role: "minecraft-dev", userId: "_minecraft_dev", minecraftServerId: "smp", channels: new Set<string>(), connectedAt: 0, connId: "c-1" } as ConnectionData,
    send: (data: string) => {
      received.push(JSON.parse(data));
      return data.length;
    },
  };
  const devConsole = createDevConsole(bridge);
  const fromPage = (msg: unknown) => devConsole.message(page as never, JSON.stringify(msg));
  return { bridge, mod, modSent, fromMod, page, received, devConsole, fromPage };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("minecraft dev console", () => {
  test("welcomes with the state, then mirrors connects and frames", async () => {
    const { bridge, mod, fromMod, page, received, devConsole } = setup();
    devConsole.open(page as never);
    expect(received[0]).toMatchObject({ type: "welcome", server_id: "smp", connected: false, state: null });

    bridge.connect("smp", mod);
    fromMod({ type: "hello", plugin_version: "1.0.0", server_version: "26.3", actions: [{ action: "event.launch", description: "x" }], online_players: [STREAMER] });
    await flush();

    expect(received.some((m) => m.type === "server" && m.event === "connect")).toBe(true);
    expect(received.some((m) => m.type === "frame" && m.direction === "in" && (m.message as { type: string }).type === "hello")).toBe(true);
    const last = received.filter((m) => m.type === "state").at(-1) as { state: { ready: boolean; actions: string[]; online: unknown[] } };
    expect(last.state.ready).toBe(true);
    expect(last.state.actions).toEqual(["event.launch"]);
    expect(last.state.online).toEqual([{ uuid: STREAMER.uuid, name: STREAMER.name }]);
  });

  test("sends a trigger through the bridge and answers with its outcome", async () => {
    const { bridge, mod, modSent, fromMod, page, received, devConsole, fromPage } = setup();
    bridge.connect("smp", mod);
    fromMod({ type: "hello", plugin_version: "1.0.0", server_version: "26.3", actions: [{ action: "event.launch", description: "x" }], online_players: [STREAMER] });
    devConsole.open(page as never);

    fromPage({ type: "trigger", id: "t1", request: { action: "event.launch", player_uuid: STREAMER.uuid, viewer_name: "tester" } });
    expect(modSent).toHaveLength(1);
    expect(modSent[0]).toMatchObject({ type: "action.trigger", action: "event.launch", request_id: "req-1" });
    expect(received.some((m) => m.type === "frame" && m.direction === "out")).toBe(true);

    fromMod({ type: "action.result", request_id: "req-1", action: "event.launch", status: "ok" });
    await flush();
    expect(received.find((m) => m.type === "outcome")).toMatchObject({ id: "t1", outcome: { sent: true, status: "ok" } });
  });

  test("a trigger that fails the schema comes back as invalid and is never sent", () => {
    const { bridge, mod, modSent, page, received, devConsole, fromPage } = setup();
    bridge.connect("smp", mod);
    devConsole.open(page as never);
    fromPage({ type: "trigger", id: "t2", request: { action: "disaster.supernova", player_uuid: STREAMER.uuid, metadata: { level: 99 } } });
    expect(modSent).toHaveLength(0);
    expect(received.at(-1)).toMatchObject({ type: "invalid", id: "t2" });
  });

  test("close stops the mirror", () => {
    const { bridge, mod, page, received, devConsole } = setup();
    devConsole.open(page as never);
    devConsole.close(page as never);
    const before = received.length;
    bridge.connect("smp", mod);
    expect(received).toHaveLength(before);
  });
});

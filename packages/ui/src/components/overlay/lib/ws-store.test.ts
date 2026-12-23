import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { joinOverlayRoomsWith, subscribeToWsRoom } from "./ws-store";

const LINK = "a".repeat(64);
const realWebSocket = globalThis.WebSocket;
let dialed: string[];

beforeEach(() => {
  dialed = [];
  globalThis.WebSocket = class {
    constructor(url: string) {
      dialed.push(new URL(url).searchParams.get("token") ?? "");
    }
    close() {}
  } as unknown as typeof WebSocket;
});
afterEach(() => {
  globalThis.WebSocket = realWebSocket;
});

/** Opens the scene's room and leaves it again. */
async function join(): Promise<void> {
  const leave = subscribeToWsRoom(LINK, "ws://ws.test", () => {});
  await Bun.sleep(0);
  leave();
}

describe("the token an overlay room is joined with", () => {
  test("a live overlay uses its link", async () => {
    await join();
    expect(dialed).toEqual([LINK]);
  });

  test("the editor uses the streamer's own token, asked for on every dial, until it closes", async () => {
    let asked = 0;
    const stop = joinOverlayRoomsWith(async () => `session-${++asked}`);
    await join();
    await join();
    stop();
    await join();
    expect(dialed).toEqual(["session-1", "session-2", LINK]);
  });
});

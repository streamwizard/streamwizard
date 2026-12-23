import { describe, expect, it } from "bun:test";
import { createChatCommandCounter } from "./trackChatCommand";

function setup() {
  const sent: { broadcasterId: string; commandType: string; command: string | null; count: number }[] = [];
  let now = 0;
  const counter = createChatCommandCounter({
    now: () => now,
    send: ({ broadcasterId, commandType, command, count }) =>
      void sent.push({ broadcasterId, commandType, command, count }),
  });
  return { sent, counter, advance: (ms: number) => (now += ms) };
}

const MINUTE = 60_000;

describe("createChatCommandCounter", () => {
  it("sends one event per channel and command with the number of uses", async () => {
    const { sent, counter, advance } = setup();
    for (let i = 0; i < 250; i++) counter.record("chan-1", "default", "!uptime");
    await counter.flush();
    expect(sent).toHaveLength(0);

    advance(5 * MINUTE);
    await counter.flush();
    expect(sent).toEqual([{ broadcasterId: "chan-1", commandType: "default", command: "!uptime", count: 250 }]);
  });

  it("keeps channels and commands apart", async () => {
    const { sent, counter, advance } = setup();
    counter.record("chan-1", "default", "!uptime");
    counter.record("chan-1", "default", "!followage");
    counter.record("chan-2", "default", "!uptime");
    advance(5 * MINUTE);
    await counter.flush();
    expect(sent).toHaveLength(3);
  });

  it("adds a channel's custom commands together and never sends their names", async () => {
    const { sent, counter, advance } = setup();
    counter.record("chan-1", "custom", "!my-secret-giveaway");
    counter.record("chan-1", "custom", "!discord");
    advance(5 * MINUTE);
    await counter.flush();
    expect(sent).toEqual([{ broadcasterId: "chan-1", commandType: "custom", command: null, count: 2 }]);
  });
});

import { describe, expect, it } from "bun:test";
import { createCommandGate } from "./command-gate";

function setup() {
  let now = 0;
  const gate = createCommandGate({ cooldownMs: 5_000, seenTtlMs: 600_000, now: () => now });
  return { gate, advance: (ms: number) => (now += ms) };
}

describe("createCommandGate", () => {
  it("lets a command through once per cooldown in a channel", () => {
    const { gate, advance } = setup();
    expect(gate.allow("chan-1", "cmd-discord", "m1")).toBe(true);
    expect(gate.allow("chan-1", "cmd-discord", "m2")).toBe(false);

    advance(4_999);
    expect(gate.allow("chan-1", "cmd-discord", "m3")).toBe(false);

    advance(1);
    expect(gate.allow("chan-1", "cmd-discord", "m4")).toBe(true);
    expect(gate.allow("chan-1", "cmd-discord", "m5")).toBe(false);
  });

  it("starts the cooldown at the reply, not at a message it turned away", () => {
    const { gate, advance } = setup();
    expect(gate.allow("chan-1", "cmd-discord", "m1")).toBe(true);
    advance(4_000);
    expect(gate.allow("chan-1", "cmd-discord", "m2")).toBe(false);
    advance(1_000);
    expect(gate.allow("chan-1", "cmd-discord", "m3")).toBe(true);
  });

  it("keeps commands and channels apart", () => {
    const { gate } = setup();
    expect(gate.allow("chan-1", "cmd-discord", "m1")).toBe(true);
    expect(gate.allow("chan-1", "cmd-uptime", "m2")).toBe(true);
    expect(gate.allow("chan-2", "cmd-discord", "m3")).toBe(true);
    expect(gate.allow("chan-2", "cmd-uptime", "m4")).toBe(true);
  });

  it("answers a message once, also when it arrives again after the cooldown", () => {
    const { gate, advance } = setup();
    expect(gate.allow("chan-1", "cmd-discord", "m1")).toBe(true);
    advance(5_000);
    expect(gate.allow("chan-1", "cmd-discord", "m1")).toBe(false);
    expect(gate.allow("chan-1", "cmd-discord", "m2")).toBe(true);
  });

  it("doesn't answer a second copy of a message the cooldown turned away", () => {
    const { gate, advance } = setup();
    expect(gate.allow("chan-1", "cmd-discord", "m1")).toBe(true);
    expect(gate.allow("chan-1", "cmd-discord", "m2")).toBe(false);
    advance(5_000);
    expect(gate.allow("chan-1", "cmd-discord", "m2")).toBe(false);
  });

  it("a repeated message doesn't restart the cooldown", () => {
    const { gate, advance } = setup();
    expect(gate.allow("chan-1", "cmd-discord", "m1")).toBe(true);
    advance(4_000);
    expect(gate.allow("chan-1", "cmd-discord", "m1")).toBe(false);
    advance(1_000);
    expect(gate.allow("chan-1", "cmd-discord", "m2")).toBe(true);
  });

  it("forgets a message id after its window", () => {
    const { gate, advance } = setup();
    expect(gate.allow("chan-1", "cmd-discord", "m1")).toBe(true);
    advance(600_000);
    expect(gate.allow("chan-1", "cmd-discord", "m1")).toBe(true);
  });

  it("uses a five second cooldown and a ten minute message window by default", () => {
    let now = 0;
    const gate = createCommandGate({ now: () => now });
    expect(gate.allow("chan-1", "cmd-discord", "m1")).toBe(true);
    now = 4_999;
    expect(gate.allow("chan-1", "cmd-discord", "m2")).toBe(false);
    now = 5_000;
    expect(gate.allow("chan-1", "cmd-discord", "m3")).toBe(true);
    now = 599_999;
    expect(gate.allow("chan-1", "cmd-uptime", "m1")).toBe(false);
    now = 600_000;
    expect(gate.allow("chan-1", "cmd-uptime", "m1")).toBe(true);
  });
});

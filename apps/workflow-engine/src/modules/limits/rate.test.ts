import { describe, expect, test } from "bun:test";
import { sentChatKey } from "@repo/workflows/sent-chat";
import { commandUsed } from "@repo/workflows/catalog/command";
import { triggersForEvent } from "@repo/workflows/catalog/registry";
import type { NeutralEventType } from "@repo/workflows/events/types";
import { createRateLimits, type RunBudget, runBudget } from "./rate";
import { memoryStore } from "./test-kit";

describe("rate limits", () => {
  test("runs per minute are counted per streamer and per minute", async () => {
    let now = 60_000 * 1000;
    const store = memoryStore();
    const limits = createRateLimits(store, () => now);
    expect(await limits.allowRun("u1", "events", 2, "r1")).toBe(true);
    expect(await limits.allowRun("u1", "events", 2, "r2")).toBe(true);
    expect(await limits.allowRun("u1", "events", 2, "r3")).toBe(false);
    expect(await limits.allowRun("u2", "events", 2, "r4")).toBe(true);
    expect([...store.ttl].filter(([key]) => key.startsWith("wf:runs:")).map(([, ttl]) => ttl)).toEqual([120, 120]);
    now += 60_000;
    expect(await limits.allowRun("u1", "events", 2, "r5")).toBe(true);
  });

  test("chat, Discord and everything else each have their own runs per minute", async () => {
    const limits = createRateLimits(memoryStore(), () => 0);
    const used = async (budget: RunBudget) => {
      let runs = 0;
      while (await limits.allowRun("u1", budget, 30, `${budget}-${runs}`)) runs++;
      return runs;
    };
    expect(await used("chat")).toBe(30);
    expect(await used("discord")).toBe(30);
    expect(await used("buttons")).toBe(30);
    expect(await used("events")).toBe(30);

    const budgets = (types: NeutralEventType[]) => types.map((type) => runBudget(triggersForEvent(type)[0]!.sample));
    expect(budgets(["stream.chat_message", "stream.automod_hold", "command.used"])).toEqual(["chat", "chat", "chat"]);
    expect(budgets(["stream.raid", "stream.subscribe", "stream.redemption"])).toEqual(["events", "events", "events"]);
    expect(budgets(["button.pressed"])).toEqual(["buttons"]);
    expect(budgets(["discord.command_used", "discord.button_clicked", "discord.member_joined"])).toEqual(["discord", "discord", "discord"]);
    if (commandUsed.sample.type !== "command.used") throw new Error("expected a command");
    expect(runBudget({ ...commandUsed.sample, data: { ...commandUsed.sample.data, platform: "discord" } })).toBe("discord");
  });

  test("a retry of the same run isn't counted again, and passes when the minute has filled up since", async () => {
    const limits = createRateLimits(memoryStore(), () => 0);
    expect(await limits.allowRun("u1", "events", 2, "r1")).toBe(true);
    expect(await limits.allowRun("u1", "events", 2, "r1")).toBe(true);
    expect(await limits.allowRun("u1", "events", 2, "r2")).toBe(true);
    expect(await limits.allowRun("u1", "events", 2, "r3")).toBe(false);
    expect(await limits.allowRun("u1", "events", 2, "r1")).toBe(true);
    // Refused stays refused.
    expect(await limits.allowRun("u1", "events", 2, "r3")).toBe(false);
  });

  test("one skipped-run line per workflow and reason each minute", async () => {
    let t = 0;
    const limits = createRateLimits(memoryStore(), () => t);
    expect(await limits.claimSkipLine("w1", "rate_limited")).toBe(true);
    expect(await limits.claimSkipLine("w1", "rate_limited")).toBe(false);
    expect(await limits.claimSkipLine("w1", "chain_too_deep")).toBe(true);
    t = 60_000;
    expect(await limits.claimSkipLine("w1", "rate_limited")).toBe(true);
  });

  test("sent messages are remembered for five minutes", async () => {
    const store = memoryStore();
    const limits = createRateLimits(store);
    expect(await limits.isOwnMessage("m1")).toBe(false);
    await limits.rememberSentMessage("m1", "b1", 1, null, "step");
    expect(await limits.isOwnMessage("m1")).toBe(true);
    expect(store.ttl.get("wf:sent:m1")).toBe(300);
  });

  test("a sent message we have no id for is found by its text, unless another step sent it", async () => {
    const store = memoryStore();
    const limits = createRateLimits(store);
    const find = (sender = "bot", step = "step") => limits.findSentChat("b1", sender, "Hi there", step);
    expect(await find()).toBeNull();
    await store.set(sentChatKey("b1", "bot", " Hi  there "), "m1", "EX", "300");
    expect(await find()).toBe("m1");
    expect(await find("someone-else")).toBeNull();
    await limits.rememberSentMessage("m1", "b1", 0, null, "step");
    expect(await find()).toBe("m1");
    expect(await find("bot", "another step")).toBeNull();
  });

  test("the same chatter right after our answer to them counts one level deeper; others don't", async () => {
    const limits = createRateLimits(memoryStore());
    expect(await limits.chainDepthFor("b1", "bot", 0)).toBe(0);
    await limits.rememberSentMessage("m1", "b1", 2, "bot", "step");
    expect(await limits.chainDepthFor("b1", "bot", 0)).toBe(3);
    // A crowd typing the command after our answer isn't a loop.
    expect(await limits.chainDepthFor("b1", "viewer", 0)).toBe(0);
    expect(await limits.chainDepthFor("b2", "bot", 0)).toBe(0);
  });

  test("cooldowns: global and per person", async () => {
    const limits = createRateLimits(memoryStore());
    const cd = { globalSeconds: 0, userSeconds: 60 };
    expect(await limits.passCooldown("w", "u1", cd, "e1")).toBe(true);
    expect(await limits.passCooldown("w", "u1", cd, "e2")).toBe(false);
    expect(await limits.passCooldown("w", "u2", cd, "e3")).toBe(true);
    const global = { globalSeconds: 30, userSeconds: 0 };
    expect(await limits.passCooldown("g", "u1", global, "e4")).toBe(true);
    expect(await limits.passCooldown("g", "u2", global, "e5")).toBe(false);
    expect(await limits.passCooldown("free", "u1", { globalSeconds: 0, userSeconds: 0 }, "e6")).toBe(true);
  });

  test("a cooldown lets the event that started it through again, and nobody else", async () => {
    const limits = createRateLimits(memoryStore());
    const both = { globalSeconds: 30, userSeconds: 60 };
    expect(await limits.passCooldown("w", "u1", both, "e1")).toBe(true);
    expect(await limits.passCooldown("w", "u1", both, "e1")).toBe(true);
    expect(await limits.passCooldown("w", "u1", both, "e2")).toBe(false);
    expect(await limits.passCooldown("w", "u2", both, "e3")).toBe(false);
    // The refused ones didn't take it over.
    expect(await limits.passCooldown("w", "u1", both, "e1")).toBe(true);
  });
});

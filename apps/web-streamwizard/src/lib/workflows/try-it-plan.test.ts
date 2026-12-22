import { describe, expect, test } from "bun:test";
import { tryItAsks, tryItProblem } from "./try-it-plan";

const clean = { dirty: false, enabled: true, issues: [], needsReconnect: false };
const edited = { ...clean, dirty: true };
const unfinished = { code: "invalid_config" as const, message: '"Send a chat message" is missing a setting.', nodeId: "a" };

describe("tryItProblem", () => {
  test("an unfinished step stops the save a test needs, and says what is missing", () => {
    expect(tryItProblem({ ...edited, issues: [unfinished] })).toBe(unfinished.message);
    expect(tryItProblem({ ...edited, enabled: false, issues: [unfinished] })).toBe(unfinished.message);
  });

  test("a live workflow isn't switched off by that save", () => {
    expect(tryItProblem({ ...edited, needsReconnect: true })).toContain("Reconnect Twitch");
    expect(tryItProblem({ ...edited, needsReconnect: true, enabled: false })).toBeNull();
  });

  test("with nothing to save there is nothing to stop", () => {
    expect(tryItProblem(edited)).toBeNull();
    expect(tryItProblem({ ...clean, issues: [unfinished], needsReconnect: true })).toBeNull();
  });
});

test("a test asks first when it saves, or does something to a viewer or the channel; a chat message just runs", () => {
  const chat = { nodeId: "a", step: "Send chat message", details: [], when: [], asksFirst: false };
  expect(tryItAsks(false, [chat])).toBe(false);
  expect(tryItAsks(false, [chat, { ...chat, step: "Run an ad", asksFirst: true }])).toBe(true);
  expect(tryItAsks(true, [chat])).toBe(true);
});

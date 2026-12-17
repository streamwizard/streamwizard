import { describe, expect, test } from "bun:test";
import { definitionWithTrigger, insertStep } from "@repo/workflows/definition/edit";
import { createCheckedDefinitions } from "./checked";

const valid = insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, "flow.wait", { seconds: 5 }).definition;

function checked(revision: unknown, limits = { max_steps_per_workflow: 20, allowed_step_types: null as string[] | null }, prefix?: string) {
  return createCheckedDefinitions({ revision: async () => revision as never, limits: async () => limits, picturePrefix: () => prefix });
}

describe("checked definitions", () => {
  test("a valid revision runs, with its configs parsed", async () => {
    const result = await checked(valid)("w", 1, "u");
    expect(result).toMatchObject({ ok: true });
  });

  test("a revision the validator refuses, or the plan no longer allows, says why", async () => {
    const broken = { schemaVersion: 1, nodes: [{ id: "trigger", type: "twitch.raid", config: {} }, { id: "w", type: "flow.wait", config: {} }], edges: [{ from: "trigger", to: "w", kind: "next" }] };
    expect(await checked(broken)("w", 1, "u")).toMatchObject({ ok: false });
    const notAllowed = await checked(valid, { max_steps_per_workflow: 20, allowed_step_types: ["twitch.raid"] })("w", 1, "u");
    expect(notAllowed).toMatchObject({ ok: false, problem: expect.stringContaining("Open it and save it again.") });
  });

  test("a missing revision is null", async () => {
    expect(await checked(null)("w", 1, "u")).toBeNull();
  });

  test("a picture from outside the owner's media never runs, when the engine knows the CDN", async () => {
    const show = insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, "overlay.show_message", {
      overlayItemId: "0f6b7a52-3c1d-4e8f-9a2b-6c5d4e3f2a1b",
      text: "Hi",
      imageUrl: "https://evil.example/x.png",
      seconds: 8,
    }).definition;
    const limits = { max_steps_per_workflow: 20, allowed_step_types: null };
    expect(await checked(show, limits, "https://cdn.example/assets/u/")("w", 1, "u")).toMatchObject({ ok: false });
    expect(await checked(show, limits)("w", 1, "u")).toMatchObject({ ok: true });
  });
});

import { describe, expect, test } from "bun:test";
import { listSteps } from "@repo/workflows/catalog/registry";
import { BUILT_IN_STEPS, handlerTypes } from "./registry";

describe("handler registry", () => {
  test("every catalog action has exactly one handler, and every handler a catalog action", () => {
    const actions = listSteps({ kind: "action", includeHidden: true })
      .map((s) => s.type)
      .filter((type) => !(BUILT_IN_STEPS as readonly string[]).includes(type))
      .sort();
    expect(handlerTypes().sort()).toEqual(actions);
  });

  test("built-in steps exist in the catalog", () => {
    const all = listSteps({ includeHidden: true }).map((s) => s.type);
    for (const type of BUILT_IN_STEPS) expect(all).toContain(type);
  });
});

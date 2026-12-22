import { describe, expect, test } from "bun:test";
import type { OverlayElement } from "@repo/supabase/queries/overlays/workflow-players";
import { elementNotice, elementsFor } from "./overlay-elements";

function element(type: string, over: Partial<OverlayElement> = {}): OverlayElement {
  return { id: type, type, label: type, isVisible: true, sceneId: "s", sceneName: "Main", startedByWorkflow: false, ...over };
}

describe("overlay elements in the builder", () => {
  const all = ["workflow_player_widget", "text_widget", "timer_widget", "image_widget"].map((type) => element(type));

  test("each field offers the elements its step can change", () => {
    const types = (input: Parameters<typeof elementsFor>[0]) => elementsFor(input, all).map((e) => e.type);
    expect(types("overlay_player")).toEqual(["workflow_player_widget"]);
    expect(types("overlay_text")).toEqual(["text_widget"]);
    expect(types("overlay_timer")).toEqual(["timer_widget"]);
    expect(types("overlay_element")).toEqual(["text_widget", "timer_widget", "image_widget"]);
  });

  test("warns when the step will be skipped", () => {
    expect(elementNotice("overlay_player", undefined)).toContain("isn't in your overlays");
    expect(elementNotice("overlay_player", element("workflow_player_widget", { isVisible: false }))).toContain("hidden");
    expect(elementNotice("overlay_player", element("workflow_player_widget"))).toBeNull();
    // Hidden is fine for something the step is there to show.
    expect(elementNotice("overlay_element", element("image_widget", { isVisible: false }))).toBeNull();
    expect(elementNotice("overlay_timer", element("timer_widget"))).toContain("counts by itself");
    expect(elementNotice("overlay_timer", element("timer_widget", { startedByWorkflow: true }))).toBeNull();
  });
});

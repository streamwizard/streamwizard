import { afterEach, expect, test } from "bun:test";
import { definitionWithTrigger, insertStep } from "@repo/workflows/definition/edit";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { SettingsPanel } from "./settings-panel";

// Rendering on the server reads the store's initial state.
const initial = useWorkflowBuilderStore.getInitialState();
const { definition, selectedId } = initial;
afterEach(() => {
  Object.assign(initial, { definition, selectedId });
});

/** The key on what the panel draws for a step: another key makes React start the boxes over. */
function panelKey(state: { definition: typeof definition; selectedId: string }): string | null {
  Object.assign(initial, state);
  let key: string | null = null;
  function Probe(): ReactNode {
    const panel = SettingsPanel();
    key = panel?.key ?? null;
    return panel;
  }
  renderToStaticMarkup(<Probe />);
  return key;
}

test("each step gets its own settings boxes, so typed text and a late Twitch answer stay with their step", () => {
  const shoutout = insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, "twitch.shoutout", { userId: "111" });
  const ban = insertStep(shoutout.definition, { from: shoutout.nodeId, kind: "next" }, "twitch.ban", { userId: "222", state: "ban" });

  const first = panelKey({ definition: ban.definition, selectedId: shoutout.nodeId });
  const second = panelKey({ definition: ban.definition, selectedId: ban.nodeId });
  expect(first).toBe(shoutout.nodeId);
  expect(second).toBe(ban.nodeId);
});

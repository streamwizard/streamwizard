import { afterEach, expect, test } from "bun:test";
import { definitionWithTrigger, insertStep } from "@repo/workflows/definition/edit";
import { type NodeProps, ReactFlowProvider } from "@xyflow/react";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { CardOutcome } from "@/lib/workflows/try-it-outcomes";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { BuilderStatusContext } from "../builder-status";
import type { FlowNode } from "./layout";
import { StepNode } from "./step-node";

// Rendering on the server reads the store's initial state.
const initial = useWorkflowBuilderStore.getInitialState();
const { definition } = initial;
afterEach(() => {
  Object.assign(initial, { definition });
});

/** The card of one step in a test run that is there now, or just was. */
function card(type: string, config: Record<string, unknown>, outcome: CardOutcome): string {
  const added = insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, type, config);
  Object.assign(initial, { definition: added.definition });
  const props = { id: added.nodeId, type: "step", data: { nodeId: added.nodeId } } as NodeProps<Extract<FlowNode, { type: "step" }>>;
  const status: ComponentProps<typeof BuilderStatusContext.Provider>["value"] = {
    enabled: false,
    issuesByNode: new Map(),
    missingScopeNodes: new Set(),
    outcomes: new Map([[added.nodeId, { outcome, message: null, at: Date.now() }]]),
  };
  return renderToStaticMarkup(
    <ReactFlowProvider>
      <BuilderStatusContext.Provider value={status}>
        <StepNode {...props} />
      </BuilderStatusContext.Provider>
    </ReactFlowProvider>,
  );
}

const NOTE = "It can take up to half a minute";
const forChat = { event: "stream.chat_message", who: "anyone", command: "!yes", seconds: 60 };

test("a test that waits for something says it can take a while before we see it", () => {
  expect(card("flow.wait_for", forChat, "waiting")).toContain(NOTE);
});

test("the note goes away when the test goes on", () => {
  expect(card("flow.wait_for", forChat, "ok")).not.toContain(NOTE);
});

test("a plain Wait and a button in Discord have no such delay", () => {
  expect(card("flow.wait", { seconds: 60 }, "waiting")).not.toContain(NOTE);
  expect(card("flow.wait_for", { ...forChat, event: "discord.button_clicked" }, "waiting")).not.toContain(NOTE);
});

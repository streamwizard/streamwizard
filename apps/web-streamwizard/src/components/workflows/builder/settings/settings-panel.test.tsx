import { afterEach, expect, test } from "bun:test";
import { definitionWithTrigger, insertStep } from "@repo/workflows/definition/edit";
import { Children, type ComponentProps, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { AudienceField } from "@/components/shared/fields/audience-field";
import { readAudience } from "@/components/shared/fields/audience-value";
import { FieldInput } from "./field-input";
import { SettingsPanel } from "./settings-panel";

// Rendering on the server reads the store's initial state.
const initial = useWorkflowBuilderStore.getInitialState();
const { definition, selectedId } = initial;
afterEach(() => {
  Object.assign(initial, { definition, selectedId });
});

/** What the panel draws for a step. */
function drawPanel(state: { definition: typeof definition; selectedId: string }): ReturnType<typeof SettingsPanel> {
  Object.assign(initial, state);
  let panel: ReturnType<typeof SettingsPanel> = null;
  function Probe(): ReactNode {
    panel = SettingsPanel();
    return panel;
  }
  renderToStaticMarkup(<Probe />);
  return panel;
}

/** The key on it: another key makes React start the boxes over. */
const panelKey = (state: Parameters<typeof drawPanel>[0]) => drawPanel(state)?.key ?? null;

/** The props of every element of one component in what was drawn. */
function drawn<P extends object>(node: ReactNode, component: (props: P) => ReactNode): P[] {
  return Children.toArray(node).flatMap((child) => {
    if (!isValidElement<P & { children?: ReactNode }>(child)) return [];
    return child.type === component ? [child.props] : drawn(child.props.children, component);
  });
}

test("each step gets its own settings boxes, so typed text and a late Twitch answer stay with their step", () => {
  const shoutout = insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, "twitch.shoutout", { userId: "111" });
  const ban = insertStep(shoutout.definition, { from: shoutout.nodeId, kind: "next" }, "twitch.ban", { userId: "222", state: "ban" });

  const first = panelKey({ definition: ban.definition, selectedId: shoutout.nodeId });
  const second = panelKey({ definition: ban.definition, selectedId: ban.nodeId });
  expect(first).toBe(shoutout.nodeId);
  expect(second).toBe(ban.nodeId);
});

/** Opens the settings of a chat command, and gives its boxes as they were drawn at that moment. */
function openCommand() {
  const command = definitionWithTrigger("twitch.chat_message", { command: "!hype" });
  useWorkflowBuilderStore.getState().load("Command", command);
  const boxes = drawn<ComponentProps<typeof FieldInput>>(drawPanel({ definition: command, selectedId: "trigger" }), FieldInput);
  return {
    box: (key: string) => boxes.find((box) => box.field.key === key)!,
    config: () => useWorkflowBuilderStore.getState().definition.nodes.find((n) => n.id === "trigger")!.config,
  };
}

test("an answer that comes in late leaves the other settings as they are by then", () => {
  const { box, config } = openCommand();
  const [first, second] = [box("command"), box("who")];
  first.onChange("!hello");
  second.onChange({ roles: ["vip"] });
  expect(config()).toMatchObject({ command: "!hello", who: { roles: ["vip"] } });
});

test("two names added right after each other are both in the list, and so is a role ticked in between", () => {
  const { box, config } = openCommand();
  const [who] = drawn(FieldInput(box("who")), AudienceField);
  // Both lookups started before either answer was in.
  const add = (id: string) => who!.onUpdate((now) => ({ ...now, blockUsers: [...now.blockUsers, { id, login: `viewer_${id}` }] }));
  add("1");
  who!.onUpdate((now) => ({ ...now, roles: ["moderator"] }));
  add("2");
  expect(readAudience(config().who)).toMatchObject({ roles: ["moderator"], blockUsers: [{ id: "1" }, { id: "2" }] });
});

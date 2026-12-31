import { beforeEach, describe, expect, mock, test } from "bun:test";
import { definitionWithTrigger } from "@repo/workflows/definition/edit";
import { Children, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";

// The remove button of a path, in both steps that have paths: what its toast
// says, and what that toast's Undo takes back.

let shown: { message: string; undo: () => void }[] = [];
let dismissed: unknown[] = [];

// Spread the real exports: bun shares module mocks across test files.
const real = await import("sonner");
const toast = Object.assign((message: string, options: { action: { onClick: () => void } }) => shown.push({ message, undo: options.action.onClick }), real.toast, {
  dismiss: (id: unknown) => dismissed.push(id),
});
mock.module("sonner", () => ({ ...real, toast }));

const { PathsField } = await import("./paths-field");
const { RandomPathsField } = await import("./random-paths-field");

type Path = { id: string; name: string };
type Field = (props: { id: string; value: unknown; onChange(paths: unknown): void }) => ReactNode;

const store = () => useWorkflowBuilderStore.getState();
const config = (id: string) => store().definition.nodes.find((n) => n.id === id)!.config;
const pathNames = (id: string) => (config(id).paths as Path[]).map((path) => path.name);

/** The click of every button with this label in what was drawn. */
function clicks(node: ReactNode, label: string): (() => void)[] {
  return Children.toArray(node).flatMap((child) => {
    if (!isValidElement<{ "aria-label"?: string; onClick(): void; children?: ReactNode }>(child)) return [];
    return child.props["aria-label"] === label ? [child.props.onClick] : clicks(child.props.children, label);
  });
}

beforeEach(() => {
  shown = [];
  dismissed = [];
});

describe.each([
  ["flow.choose_path", PathsField as Field, "Remove this path"],
  ["flow.random_split", RandomPathsField as Field, "Remove path"],
])("%s", (type, Paths, label) => {
  /** Raid, chat message, and the step with a last path called Extra. */
  function open() {
    store().load("Raid", definitionWithTrigger("twitch.raid"));
    store().insertAt({ from: "trigger", kind: "next" }, "twitch.send_chat");
    const chat = store().selectedId ?? "";
    store().insertAt({ from: chat, kind: "next" }, type);
    const split = store().selectedId ?? "";
    store().changeSetting(split, "paths", (now) => [...(now as Path[]), { ...(now as Path[])[0], id: "extra", name: "Extra" }]);
    store().rename(split, "Pick one");
    return { chat, split };
  }

  /** Presses the X of the last path, wired to the store as the settings panel does it. */
  function removeLast(split: string) {
    let buttons: (() => void)[] = [];
    function Probe(): ReactNode {
      const drawn = Paths({ id: "paths", value: config(split).paths, onChange: (next) => store().changeSetting(split, "paths", () => next) });
      buttons = clicks(drawn, label);
      return drawn;
    }
    renderToStaticMarkup(<Probe />);
    buttons.at(-1)?.();
  }

  test("the toast's Undo brings the removed path back", () => {
    const { split } = open();
    const before = pathNames(split);
    removeLast(split);
    expect(pathNames(split)).toEqual(before.slice(0, -1));
    expect(shown.map((t) => t.message)).toEqual(["Path removed"]);
    shown[0]?.undo();
    expect(pathNames(split)).toEqual(before);
  });

  test("once something else changed the toast goes away, and its Undo leaves that change alone", () => {
    const { chat, split } = open();
    removeLast(split);
    store().changeSetting(chat, "message", () => "Typed after");
    expect(dismissed).toEqual([1]);
    shown[0]?.undo();
    expect(config(chat).message).toBe("Typed after");
    expect(pathNames(split)).not.toContain("Extra");
  });

  test("a path with steps on it is only called removed after the OK", () => {
    const { split } = open();
    store().insertAt({ from: split, kind: "path:extra" }, "flow.wait");

    removeLast(split);
    expect(store().losing).toMatchObject({ why: "path", count: 1 });
    expect(shown).toEqual([]);
    store().askLosing(null); // Keep them
    expect(shown).toEqual([]);
    expect(pathNames(split)).toContain("Extra");

    removeLast(split);
    const { losing } = store();
    store().askLosing(null);
    losing?.onConfirm();
    expect(pathNames(split)).not.toContain("Extra");
    expect(shown.map((t) => t.message)).toEqual(["Path removed"]);
    shown[0]?.undo();
    expect(pathNames(split)).toContain("Extra");
  });
});

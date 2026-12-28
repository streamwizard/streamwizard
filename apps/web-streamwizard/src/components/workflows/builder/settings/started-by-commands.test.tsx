import { afterEach, describe, expect, test } from "bun:test";
import { CommandSchema } from "@repo/commands/schema";
import { definitionWithTrigger } from "@repo/workflows/definition/edit";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { OwnCommand } from "@/server/commands/load";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { NO_DISCORD } from "@/lib/workflows/discord-choices";
import { BuilderOptionsContext } from "../builder-options";
import { SettingsPanel } from "./settings-panel";

type Options = ComponentProps<typeof BuilderOptionsContext.Provider>["value"];

const THIS = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

const initial = useWorkflowBuilderStore.getInitialState();
const { definition: noDefinition, selectedId: nothing } = initial;
afterEach(() => void Object.assign(initial, { definition: noDefinition, selectedId: nothing }));

const starting = (name: string, workflowId: string): OwnCommand => ({
  id: name,
  command: CommandSchema.parse({ names: [name], answer: null, startsWorkflow: true, workflowId }),
  workflow: { name: "Some workflow", state: "on" },
});

function panel(commands: OwnCommand[], isSaved = true): string {
  Object.assign(initial, { definition: definitionWithTrigger("command.used"), selectedId: "trigger" });
  const value: Options = {
    elements: [],
    overlays: [],
    rewards: null,
    plan: { allowedStepTypes: null, products: [] },
    discord: NO_DISCORD,
    commands: null,
    startedBy: { workflowId: THIS, isSaved, commands, bot: "none", granted: null },
    values: { channel: [], viewer: [] },
  };
  return renderToStaticMarkup(
    <BuilderOptionsContext.Provider value={value}>
      <SettingsPanel />
    </BuilderOptionsContext.Provider>,
  );
}

describe("the commands of a workflow", () => {
  test("can be added without leaving it", () => {
    const html = panel([]);
    expect(html).toContain("None yet");
    expect(html).toContain("Add a command");
    expect(html).not.toContain("/dashboard/commands");
  });

  test("shows its own with a switch and a menu, not those of another workflow", () => {
    const html = panel([starting("hype", THIS), starting("death", OTHER)]);
    expect(html).toContain('aria-label="!hype, on or off"');
    expect(html).toContain("More for !hype");
    expect(html).not.toContain("!death");
  });

  test("says that it saves first when the trigger isn't saved yet", () => {
    expect(panel([], false)).toContain("Save and add a command");
  });
});

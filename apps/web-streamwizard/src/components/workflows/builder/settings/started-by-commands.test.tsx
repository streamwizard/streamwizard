import { afterEach, describe, expect, test } from "bun:test";
import { CommandSchema } from "@repo/commands/schema";
import { definitionWithTrigger } from "@repo/workflows/definition/edit";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { StartingCommand } from "@/server/commands/load";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { NO_DISCORD } from "@/lib/workflows/discord-choices";
import { BuilderOptionsContext } from "../builder-options";
import { SettingsPanel } from "./settings-panel";

type Options = ComponentProps<typeof BuilderOptionsContext.Provider>["value"];

const THIS = "11111111-1111-4111-8111-111111111111";

const initial = useWorkflowBuilderStore.getInitialState();
const { definition: noDefinition, selectedId: nothing } = initial;
afterEach(() => void Object.assign(initial, { definition: noDefinition, selectedId: nothing }));

const starting = (name: string): StartingCommand => ({
  id: name,
  command: CommandSchema.parse({ names: [name], answer: null, startsWorkflow: true, workflowId: THIS }),
  workflow: { name: "Some workflow", state: "on", readyMade: null },
});

function panel(commands: StartingCommand[]): string {
  Object.assign(initial, { definition: definitionWithTrigger("command.used"), selectedId: "trigger" });
  const value: Options = {
    elements: [],
    overlays: [],
    rewards: null,
    plan: { allowedStepTypes: null, products: [] },
    discord: NO_DISCORD,
    commands: null,
    readyMade: null, startedBy: { workflowId: THIS, isSaved: true, commands, bot: "none", granted: null },
    values: { channel: [], viewer: [] },
  };
  return renderToStaticMarkup(
    <BuilderOptionsContext.Provider value={value}>
      <SettingsPanel />
    </BuilderOptionsContext.Provider>,
  );
}

describe("the command of a workflow", () => {
  test("a new one has its settings right there", () => {
    const html = panel([]);
    for (const text of ["Command", "Aliases", "Who can use it", "Everyone", "Cooldown", "All settings"]) expect(html).toContain(text);
    expect(html).toContain("nothing starts this workflow");
  });

  test("is there without a switch, and aliases are the way to add more", () => {
    const html = panel([starting("hype")]);
    expect(html).toContain('value="hype"');
    expect(html).toContain("More for !hype");
    expect(html).not.toContain("on or off");
    expect(html).not.toContain("another command");
  });

  test("with more than one, picks which one is open", () => {
    const html = panel([starting("hype"), starting("boom")]);
    expect(html).toContain("2 commands start this");
    expect(html).toContain('value="hype"');
    expect(html).not.toContain('value="boom"');
  });
});

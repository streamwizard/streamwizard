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

function panel(commands: OwnCommand[]): string {
  Object.assign(initial, { definition: definitionWithTrigger("command.used"), selectedId: "trigger" });
  const value: Options = {
    elements: [],
    overlays: [],
    rewards: null,
    plan: { allowedStepTypes: null, products: [] },
    discord: NO_DISCORD,
    commands: null,
    startedBy: { workflowId: THIS, isSaved: true, commands, bot: "none", granted: null },
    values: { channel: [], viewer: [] },
  };
  return renderToStaticMarkup(
    <BuilderOptionsContext.Provider value={value}>
      <SettingsPanel />
    </BuilderOptionsContext.Provider>,
  );
}

describe("the commands of a workflow", () => {
  test("a new one has its settings right there", () => {
    const html = panel([]);
    for (const text of ["Command", "Other names", "Who can use it", "Cooldown", "All settings"]) expect(html).toContain(text);
    expect(html).not.toContain("/dashboard/commands");
    expect(html).not.toContain("Add another command");
  });

  test("shows its own, without a switch, and not that of another workflow", () => {
    const html = panel([starting("hype", THIS), starting("death", OTHER)]);
    expect(html).toContain('value="hype"');
    expect(html).toContain("More for !hype");
    expect(html).toContain("Add another command");
    expect(html).not.toContain("on or off");
    expect(html).not.toContain("death");
  });

  test("with more than one, picks which one is open", () => {
    const html = panel([starting("hype", THIS), starting("boom", THIS)]);
    expect(html).toContain("!boom");
    expect(html).toContain('value="hype"');
    expect(html).not.toContain('value="boom"');
  });
});

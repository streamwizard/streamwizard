import { afterEach, describe, expect, test } from "bun:test";
import { CommandSchema } from "@repo/commands/schema";
import { definitionWithTrigger, insertStep, lastSlot } from "@repo/workflows/definition/edit";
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
  updatedAt: "2027-01-01T00:00:00+00:00",
  command: CommandSchema.parse({ names: [name], answer: null, startsWorkflow: true, workflowId: THIS }),
  workflow: { name: "Some workflow", state: "on", readyMade: null, answers: false },
});

function panel(commands: StartingCommand[], { bot = "none", steps = [] }: { bot?: Options["startedBy"]["bot"]; steps?: string[] } = {}): string {
  const definition = steps.reduce((def, type) => insertStep(def, lastSlot(def)!, type).definition, definitionWithTrigger("command.used"));
  Object.assign(initial, { definition, selectedId: "trigger" });
  const value: Options = {
    elements: [],
    overlays: [],
    rewards: null,
    plan: { allowedStepTypes: null, products: [] },
    discord: NO_DISCORD,
    commands: null,
    readyMade: null, startedBy: { workflowId: THIS, isSaved: true, commands, bot, granted: null },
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

  test("says what people in Discord see, until the workflow answers by itself", () => {
    const hype = starting("hype");
    const inDiscord = panel([hype], { bot: "ready" });
    expect(inDiscord).toContain("On it! /hype is running.");
    expect(inDiscord).toContain("Add your own answer");
    // It splits, so the streamer has to pick the place.
    expect(panel([hype], { bot: "ready", steps: ["flow.condition"] })).not.toContain("Add your own answer");
    const twitchOnly = { ...hype, command: { ...hype.command, onDiscord: false } };
    for (const html of [panel([hype]), panel([twitchOnly], { bot: "ready" }), panel([hype], { bot: "ready", steps: ["command.answer"] })]) expect(html).not.toContain("On it!");
  });

  test("with more than one, picks which one is open", () => {
    const html = panel([starting("hype"), starting("boom")]);
    expect(html).toContain("2 commands start this");
    expect(html).toContain('value="hype"');
    expect(html).not.toContain('value="boom"');
  });
});

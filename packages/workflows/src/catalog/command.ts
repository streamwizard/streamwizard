import { z } from "zod";
import { MEMBER_OUTPUTS, channelOutputs, SERVER_OUTPUTS } from "./discord-triggers";
import { filter, SAMPLE_HEAD, SAMPLE_USER, userOutputs } from "./twitch";
import { defineAction, defineTrigger, type OutputDef, type StepDef } from "./types";

/**
 * "Someone uses my command": a command of the Commands page (@repo/commands)
 * that starts a workflow, from Twitch chat and from Discord. Its name, who may
 * use it and its cooldown are settings of the command, and the bot checked
 * them before the event gets here.
 */

/** Names a picker would offer twice: "Their name" is the same one, on both platforms. */
const hide = (outputs: readonly OutputDef[]): OutputDef[] => outputs.map((output) => ({ ...output, hidden: true }));

export const commandUsed = defineTrigger({
  type: "command.used",
  kind: "trigger",
  provider: "command",
  event: "command.used",
  label: "Someone uses my command",
  icon: "message-square-text",
  help: "Runs when someone uses your command, in Twitch chat or in your Discord.",
  config: z.object({ filter }),
  fields: [],
  outputs: [
    { key: "name", label: "Their name", type: "string", namesPerson: true },
    { key: "text", label: "Text after the command", type: "string", typed: true },
    { key: "firstWord", label: "First word after the command", type: "string", typed: true },
    { key: "secondWord", label: "Second word after the command", type: "string", typed: true },
    { key: "afterSecondWord", label: "Text after the second word", type: "string", typed: true },
    { key: "command", label: "Command", type: "string" },
    {
      key: "platform",
      label: "Where they used it",
      type: "string",
      options: [
        { value: "twitch", label: "Twitch" },
        { value: "discord", label: "Discord" },
      ],
    },
    ...hide(userOutputs("user", "Viewer")),
    ...hide(MEMBER_OUTPUTS),
    ...hide(channelOutputs("Channel of the command")),
    ...hide(SERVER_OUTPUTS),
    { key: "workflowId", label: "Workflow id", type: "string", hidden: true },
  ],
  sample: {
    ...SAMPLE_HEAD,
    type: "command.used",
    data: {
      workflowId: "sample",
      platform: "twitch",
      command: "hype",
      text: "let's go",
      firstWord: "let's",
      secondWord: "go",
      afterSecondWord: "",
      name: SAMPLE_USER.name,
      user: SAMPLE_USER,
      messageId: "sample",
      member: null,
      channel: null,
      server: null,
    },
  },
  summary: () => "When my command is used",
});

// `!cmd add !name text`: a mod changes the list from chat. What these may touch
// is in @repo/commands (edit.ts).

const NAME = z.string().trim().min(1).max(200);
const ANSWER = z.string().trim().min(1).max(500);
const nameField = { key: "name", label: "Command", input: "template", placeholder: "!rules" } as const;
const answerField = { key: "answer", label: "What it says", input: "template", placeholder: "Be nice to each other" } as const;

const edits = {
  kind: "action",
  provider: "command",
  outputs: [
    { key: "result", label: "What happened", type: "string" },
    { key: "done", label: "It worked", type: "boolean" },
  ],
  skippedInTest: "Your commands aren't changed in a test run.",
} as const;

export const commandAdd = defineAction({
  ...edits,
  type: "command.add",
  label: "Add a command",
  icon: "circle-plus",
  help: "Makes a command that says a text. Everyone can use it.",
  config: z.object({ name: NAME, answer: ANSWER }),
  fields: [nameField, answerField],
  summary: (c) => `Add a command: ${c.name}`,
});

export const commandEdit = defineAction({
  ...edits,
  type: "command.edit",
  label: "Change a command",
  icon: "pencil",
  help: "Changes what a command says. Ready-made ones and ones that start a workflow stay as they are.",
  config: z.object({ name: NAME, answer: ANSWER }),
  fields: [nameField, answerField],
  summary: (c) => `Change a command: ${c.name}`,
});

export const commandRemove = defineAction({
  ...edits,
  type: "command.remove",
  label: "Remove a command",
  icon: "circle-minus",
  help: "Removes a command that says a text. Ready-made ones and ones that start a workflow stay.",
  config: z.object({ name: NAME }),
  fields: [nameField],
  summary: (c) => `Remove a command: ${c.name}`,
});

export const COMMAND_TRIGGERS: readonly StepDef[] = [commandUsed];
export const COMMAND_ACTIONS: readonly StepDef[] = [commandAdd, commandEdit, commandRemove];

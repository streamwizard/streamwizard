import { z } from "zod";
import { pathEdgeKind, type WorkflowDefinition } from "../definition/schema";
import { MEMBER_OUTPUTS, channelOutputs, SERVER_OUTPUTS } from "./discord-triggers";
import { filter, SAMPLE_HEAD, SAMPLE_USER, userOutputs } from "./twitch";
import { defineAction, defineTrigger, type OutputDef, type StepBranch, type StepDef } from "./types";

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

/** Says something back where the command was used. The engine knows where that is, so there is nothing to pick. */
export const commandAnswer = defineAction({
  type: "command.answer",
  kind: "action",
  provider: "command",
  label: "Answer the command",
  icon: "reply",
  help: "Answers in Twitch chat or in Discord, wherever they used the command.",
  onlyWith: ["command.used"],
  // Twitch's limit for a chat message.
  config: z.object({ message: z.string().trim().min(1).max(500) }),
  fields: [{ key: "message", label: "What the bot says", input: "template", testTagged: true }],
  summary: (c) => `Answer: ${c.message}`,
});

/** Whether a workflow has a text of its own for who used the command, on at least one of its ways. */
export const answersCommand = (definition: Pick<WorkflowDefinition, "nodes">): boolean => definition.nodes.some(({ type }) => type === commandAnswer.type);

// `!cmd add !name text`: a mod changes the list from chat. What these may touch
// is in @repo/commands (edit.ts). Each has a way out per outcome, so what the
// bot says about it is a text in the workflow and never one nobody can see.

const NAME = z.string().trim().min(1).max(200);
const ANSWER = z.string().trim().min(1).max(500);
const nameField = { key: "name", label: "Command", input: "template", placeholder: "!rules" } as const;
const answerField = { key: "answer", label: "What it says", input: "template", placeholder: "Be nice to each other" } as const;

const edits = {
  kind: "action",
  provider: "command",
  outputs: [{ key: "name", label: "Command", type: "string" }],
  skippedInTest: "Your commands aren't changed in a test run.",
} as const;

/** By outcome (`EditResult`): the first is the one where it worked. */
const ways = (labels: Record<string, string>) => {
  const list: readonly StepBranch[] = Object.entries(labels).map(([outcome, label]) => ({ kind: pathEdgeKind(outcome), label }));
  return () => list;
};

export const commandAdd = defineAction({
  ...edits,
  type: "command.add",
  label: "Add a command",
  icon: "circle-plus",
  help: "Makes a command that says a text. Everyone can use it. Below it you pick what the bot says, for each way it can go.",
  config: z.object({ name: NAME, answer: ANSWER }),
  fields: [nameField, answerField],
  branches: ways({ done: "Added", taken: "Already there", refused: "Can't be added" }),
  summary: (c) => `Add a command: ${c.name}`,
});

export const commandEdit = defineAction({
  ...edits,
  type: "command.edit",
  label: "Change a command",
  icon: "pencil",
  help: "Changes what a command says. Ready-made ones and ones that start a workflow can't be changed with this.",
  config: z.object({ name: NAME, answer: ANSWER }),
  fields: [nameField, answerField],
  branches: ways({ done: "Changed", missing: "Doesn't exist", refused: "Can't be changed" }),
  summary: (c) => `Change a command: ${c.name}`,
});

export const commandRemove = defineAction({
  ...edits,
  type: "command.remove",
  label: "Remove a command",
  icon: "circle-minus",
  help: "Removes a command that says a text. Ready-made ones and ones that start a workflow can't be removed with this.",
  config: z.object({ name: NAME }),
  fields: [nameField],
  branches: ways({ done: "Removed", missing: "Doesn't exist", refused: "Can't be removed" }),
  summary: (c) => `Remove a command: ${c.name}`,
});

export const COMMAND_TRIGGERS: readonly StepDef[] = [commandUsed];
export const COMMAND_ACTIONS: readonly StepDef[] = [commandAnswer, commandAdd, commandEdit, commandRemove];

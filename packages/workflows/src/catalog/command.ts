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

/** `!cmd add !name text`: a mod changes the list from chat. What it may touch is in @repo/commands (edit.ts). */
export const commandEdit = defineAction({
  type: "command.edit",
  kind: "action",
  provider: "command",
  label: "Add, change or remove a command",
  icon: "pencil",
  help: "Lets your mods do it from chat. They type add !name what it says, edit !name what it says, or remove !name. It only touches commands that say a text.",
  config: z.object({ text: z.string().trim().min(1).max(500) }),
  fields: [{ key: "text", label: "What they typed", input: "template", placeholder: "Pick the text after the command" }],
  outputs: [
    { key: "result", label: "What happened", type: "string" },
    { key: "done", label: "It worked", type: "boolean" },
  ],
  skippedInTest: "Your commands aren't changed in a test run.",
  summary: () => "Add, change or remove a command",
});

export const COMMAND_TRIGGERS: readonly StepDef[] = [commandUsed];
export const COMMAND_ACTIONS: readonly StepDef[] = [commandEdit];

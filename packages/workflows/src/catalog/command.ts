import { z } from "zod";
import { MEMBER_OUTPUTS, channelOutputs, SERVER_OUTPUTS } from "./discord-triggers";
import { filter, SAMPLE_HEAD, SAMPLE_USER, userOutputs } from "./twitch";
import { defineTrigger, type OutputDef, type StepDef } from "./types";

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
  help: "Runs when someone uses a command from your Commands page, in Twitch chat or in your Discord.",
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

export const COMMAND_STEPS: readonly StepDef[] = [commandUsed];

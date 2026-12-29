import {
  type BuiltMessage,
  DEFAULT_MAX_ELEMENTS,
  type MessageIssue,
  parseBuiltMessage,
  type PickableRole,
  type ValidateOptions,
  validateMessage,
  type VariableDefinition,
} from "@repo/discord-message";
import type { DiscordBuiltMessage } from "@repo/supabase/queries/discord/built-messages";

// What a streamer's own message can hold, for the builder and for the actions
// that save and post it. Only data and pure checks, so the browser can use it.

export const MESSAGE_NAME_MAX = 60;

/** What the bot fills in when it posts. It has the same list (modules/messages/fill-message.ts). */
export const messageVariables = (sample: { serverName: string; streamerName: string }): VariableDefinition[] => [
  { key: "server.name", label: "Server name", sample: sample.serverName },
  { key: "server.member_count", label: "Number of members", sample: "1,204" },
  { key: "streamer.name", label: "Your Twitch name", sample: sample.streamerName },
  { key: "streamer.url", label: "Link to your channel", sample: `https://twitch.tv/${sample.streamerName.toLowerCase()}` },
];

const VALIDATE_OPTIONS: ValidateOptions = {
  maxElements: DEFAULT_MAX_ELEMENTS,
  allowedVariables: messageVariables({ serverName: "", streamerName: "" }).map(({ key }) => key),
};

/** Everything that stands in the way of posting this message, as the builder shows it. */
export function messageIssues(message: BuiltMessage): MessageIssue[] {
  if (message.elements.length === 0) {
    return [{ code: "no_elements", elementId: null, message: "The message is still empty. Add some text or a row of buttons first." }];
  }
  return validateMessage(message, VALIDATE_OPTIONS);
}

export const ROLE_FROM_TWITCH = "The bot gives that role for something on Twitch, so people can't pick it themselves. Pick another one.";

/** What is wrong with a role members can pick, with where in the message it is. */
export const pickableRoleProblem = ({ from, label }: PickableRole, problem: string): string =>
  from === "button" ? `The button "${label || "without a text"}": ${problem}` : `"${label || "A role without a name"}" in the dropdown: ${problem}`;

/** The names on the buttons that start a workflow. */
export const workflowButtonNames = (message: BuiltMessage | null): string[] =>
  (message?.elements ?? []).flatMap((element) =>
    element.type === "buttons" ? element.buttons.flatMap((button) => (button.kind === "workflow" && button.name ? [button.name] : [])) : [],
  );

/**
 * draft    never posted
 * partly   Discord took only a part of it
 * posted   what is in Discord is what is saved here
 * changed  saved here since, so Discord still has the older one
 */
export type MessageStatus = "draft" | "partly" | "posted" | "changed";

type StoredMessage = Pick<DiscordBuiltMessage, "draft" | "draft_channel_id" | "published" | "channel_id" | "message_ids">;

export function messageStatus(row: StoredMessage): MessageStatus {
  if (row.message_ids.length === 0) return "draft";
  const published = parseBuiltMessage(row.published);
  if (!published) return "partly";
  const isSame = row.channel_id === row.draft_channel_id && JSON.stringify(published) === JSON.stringify(parseBuiltMessage(row.draft));
  return isSame ? "posted" : "changed";
}

/** "Rules" becomes "Copy of Rules", cut to what a name can hold. */
export const copyName = (name: string): string => `Copy of ${name}`.slice(0, MESSAGE_NAME_MAX).trim();

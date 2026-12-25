import {
  ApplicationCommandType,
  type APIApplicationCommand,
  type RESTPostAPIApplicationCommandsJSONBody,
} from "discord.js";

/** A command the way a server gets it, always written the same way, so ours can be compared with the one Discord has. */
export interface PlainCommand {
  /** Discord keeps one command of each type per name. */
  key: string;
  name: string;
  /** What Discord is sent. */
  body: Record<string, unknown>;
  text: string;
}

// Everything the bot's commands set. A new setting has to go in here, or it is
// never sent. Where a command works isn't one: in a server that is always there.
const COMMAND_FIELDS = ["type", "name", "description", "default_member_permissions", "nsfw", "options"];
const OPTION_FIELDS = [
  "type",
  "name",
  "description",
  "required",
  "autocomplete",
  "channel_types",
  "min_value",
  "max_value",
  "min_length",
  "max_length",
  "choices",
  "options",
];
const CHOICE_FIELDS = ["name", "value"];

/** Discord fills in what we left out, and leaves out what is off. */
const isLeftOut = (value: unknown): boolean =>
  value === undefined || value === null || value === false || value === "" || (Array.isArray(value) && value.length === 0);

function pick(source: object, fields: readonly string[]): Record<string, unknown> {
  const values = new Map<string, unknown>(Object.entries(source));
  const kept: Record<string, unknown> = {};
  for (const field of fields) {
    const value = values.get(field);
    if (isLeftOut(value)) continue;
    const inner = field === "choices" ? CHOICE_FIELDS : OPTION_FIELDS;
    kept[field] = Array.isArray(value) ? value.map((item) => (typeof item === "object" ? pick(item, inner) : item)) : value;
  }
  return kept;
}

export function plainCommand(command: RESTPostAPIApplicationCommandsJSONBody | APIApplicationCommand): PlainCommand {
  const type = command.type ?? ApplicationCommandType.ChatInput;
  const body = pick({ ...command, type }, COMMAND_FIELDS);
  return { key: `${type}:${command.name}`, name: command.name, body, text: JSON.stringify(body) };
}

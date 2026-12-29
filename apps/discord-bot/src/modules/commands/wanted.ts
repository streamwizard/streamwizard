import { InteractionContextType, type Client, type RESTPostAPIApplicationCommandsJSONBody } from "discord.js";
import { FEATURES } from "@/modules/features";
import { slashCommandsOf } from "@/modules/chat-commands/lookup";
import type { ServerAccess } from "@/modules/servers/access";
import { worksIn } from "@/modules/servers/feature";
import { type AnyCommand, isContextMenuCommand } from "@/types/discord";
import { plainCommand, type PlainCommand } from "./plain-command";
import { workflowCommands } from "./workflow-commands";

/**
 * Whether people in a server see a command. Narrower than hasCommand(): one
 * that finishes something still answers after its switch went off, but nobody
 * needs to find it any more.
 */
function showsCommand(access: ServerAccess, name: string): boolean {
  const features = FEATURES.filter((feature) => [...(feature.commands ?? []), ...(feature.finishingCommands ?? [])].includes(name));
  if (features.length === 0) return access.kind === "own";
  return features.some((feature) => worksIn(feature, access));
}

/** Every command a server should have now. None for a server that is nobody's, and only /privacy for one whose plan ended. */
export async function wantedCommands(client: Client, guildId: string, access: ServerAccess): Promise<PlainCommand[]> {
  const ours = [...client.commands.values()];
  const wanted = new Map<string, PlainCommand>();
  for (const ourCommand of ours) {
    if (!showsCommand(access, ourCommand.data.name)) continue;
    const forStreamers = access.kind !== "own" && !isContextMenuCommand(ourCommand) ? ourCommand.dataForStreamers : undefined;
    const command = plainCommand((forStreamers ?? ourCommand.data).toJSON());
    wanted.set(command.key, command);
  }
  if (access.kind !== "active") return [...wanted.values()];

  // A command of the streamer never takes the name of one of our own, also not of one
  // this server doesn't have. Of two with the same name the first one counts:
  // Discord refuses the whole list otherwise.
  const taken = new Set(ours.map(({ data }) => data.name));
  for (const body of [...(await workflowCommands(guildId)), ...(await slashCommandsOf(guildId))]) {
    const command = plainCommand(body);
    if (!taken.has(command.name) && !wanted.has(command.key)) wanted.set(command.key, command);
  }
  return [...wanted.values()];
}

/** The commands that also work in a direct message with the bot. They need no server. */
const IN_DIRECT_MESSAGES = new Set(["link", "clips", "ping", "status"]);

/** What scripts/deploy-commands.ts registers: only for direct messages, because a server gets its own list from the bot. */
export const directMessageCommands = (commands: readonly AnyCommand[]): RESTPostAPIApplicationCommandsJSONBody[] =>
  commands
    .filter(({ data }) => IN_DIRECT_MESSAGES.has(data.name))
    .map(({ data }) => ({ ...data.toJSON(), contexts: [InteractionContextType.BotDM] }));

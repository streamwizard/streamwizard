import { twitchChatMessage } from "@repo/workflows/catalog/twitch";
import { splitChatCommand } from "@repo/workflows/events/types";
import { z } from "zod";
import type { Command } from "./schema";

/** "!Socials please" as { name: "socials", text: "please" }. Null for a message that isn't a command. */
export function readCommand(message: string): { name: string; text: string } | null {
  const { command, args } = splitChatCommand(message);
  const name = command.slice(1).toLowerCase();
  return /^[a-z0-9_]{1,30}$/.test(name) ? { name, text: args } : null;
}

export type Platform = "twitch" | "discord";

/** Whether it does something there. One that starts a workflow is off while that is off. */
export const worksOn = (command: Command, platform: Platform): boolean =>
  command.enabled && (!command.startsWorkflow || command.workflow?.state === "on") && (platform === "twitch" ? command.onTwitch : command.onDiscord);

export const findCommand = (commands: readonly Command[], platform: Platform, name: string): Command | null =>
  commands.find((command) => worksOn(command, platform) && command.names.includes(name)) ?? null;

const SlashConfig = z.object({ commandName: z.string() });

/** The name, without "!" or "/", that starts a workflow with this trigger. Null when it isn't a command. */
export function workflowCommandName({ triggerType, config }: { triggerType: string; config: unknown }): string | null {
  if (triggerType === "discord.command_used") return SlashConfig.safeParse(config).data?.commandName ?? null;
  if (triggerType !== twitchChatMessage.type) return null;
  const command = twitchChatMessage.config.shape.command.safeParse((config as { command?: unknown } | null)?.command).data;
  return command ? command.slice(1).toLowerCase() : null;
}

import path from "node:path";
import type { Client } from "discord.js";
import type { AnyCommand } from "../types/discord";

const commandsDir = path.join(import.meta.dir, "..", "commands");

/** Every command the bot has: slash commands and right-click entries alike, one per file in src/commands. */
export async function readCommands(): Promise<AnyCommand[]> {
  const glob = new Bun.Glob("**/*.ts");
  const commands: AnyCommand[] = [];

  for await (const file of glob.scan({ cwd: commandsDir, absolute: true })) {
    const command = (await import(file)).default as AnyCommand | undefined;

    if (!command?.data || !command?.execute) {
      console.warn(`[commands] Skipping ${file}: missing "data" or "execute"`);
      continue;
    }

    commands.push(command);
  }
  return commands;
}

export async function loadCommands(client: Client) {
  for (const command of await readCommands()) client.commands.set(command.data.name, command);

  console.log(`[commands] Loaded ${client.commands.size} command(s)`);
}

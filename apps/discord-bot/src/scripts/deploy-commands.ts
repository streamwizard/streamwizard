import { REST, Routes } from "discord.js";
import { readCommands } from "../handlers/commandHandler";
import { directMessageCommands } from "../modules/commands/wanted";
import { env } from "../lib/env";

// Registers the commands people can use in a direct message with the bot, and
// takes away every other command that is registered for all servers at once.
// Servers aren't touched: the bot gives each one its own commands when it
// starts, also while you develop.

async function main() {
  const commands = directMessageCommands(await readCommands());
  console.log(`[deploy] Registering for direct messages: ${commands.map(({ name }) => `/${name}`).join(", ")}...`);
  await new REST().setToken(env.DISCORD_BOT_TOKEN).put(Routes.applicationCommands(env.DISCORD_CLIENT_ID), { body: commands });
  console.log("[deploy] Done.");
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error("❌ Failed to deploy commands:", error);
    process.exit(1);
  },
);

import { parseButtonCustomId } from "@repo/discord-message";
import { handleBuiltButton, isBuiltButton } from "@/lib/built-buttons";
import { handleSetupInteraction } from "@/lib/setup/setup-wizard";
import type { BotFeature } from "./feature";

/** What only StreamWizard's own server has. Its commands need no line here: a command nobody names is one of these. */
export const ownServerFeature: BotFeature = {
  name: "own server",
  inOwnServer: true,
  inStreamerServers: "never",
  components: [
    { matches: (customId) => customId.startsWith("setup:"), button: handleSetupInteraction, menu: handleSetupInteraction },
    // Buttons on messages from web-admin's message builder. Create Ticket is with the tickets.
    { matches: (customId) => isBuiltButton(customId) && parseButtonCustomId(customId)?.action !== "create_ticket", button: handleBuiltButton },
  ],
};

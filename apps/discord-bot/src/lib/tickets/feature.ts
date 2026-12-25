import { parseButtonCustomId } from "@repo/discord-message";
import { handleBuiltButton } from "@/lib/built-buttons";
import type { BotFeature } from "@/modules/servers/feature";
import { checkTickets } from "@/modules/ticket-panels/check-tickets";
import { handlePanelControl } from "@/modules/ticket-panels/panel-buttons";
import { parsePanelControlId } from "@/modules/ticket-panels/panel-ids";
import { ticketPanelRoutes } from "@/modules/ticket-panels/panel-routes";
import { handleTicketInteraction, invalidateTicketConfig } from "./index";
import { parseTicketId, TICKET_IDS } from "./ids";
import { forgetOpenTickets } from "./ticket-activity";

/** What opens a ticket. Every other ticket button and form works an open one, or rates one that closed. */
const OPENS: ReadonlySet<string> = new Set([TICKET_IDS.create, TICKET_IDS.pickCategory, TICKET_IDS.submit]);

export const ticketsFeature: BotFeature = {
  name: "tickets",
  inOwnServer: true,
  inStreamerServers: "tickets",
  commands: ["Create ticket from message", "Create ticket for user"],
  // `/ticket new` opens one: lib/tickets/open asks for itself whether it may.
  finishingCommands: ["ticket", "Pin in ticket"],
  components: [
    {
      matches: (customId) => customId.startsWith("ticket:"),
      finishes: (customId) => !OPENS.has(parseTicketId(customId).action),
      button: handleTicketInteraction,
      async menu(interaction) {
        if (interaction.isStringSelectMenu()) await handleTicketInteraction(interaction);
      },
      form: handleTicketInteraction,
    },
    { matches: (customId) => parseButtonCustomId(customId)?.action === "create_ticket", button: handleBuiltButton },
    // The panels of a streamer's server. They only open tickets.
    { matches: (customId) => parsePanelControlId(customId) !== null, button: handlePanelControl, menu: handlePanelControl },
  ],
  serverRoutes: ticketPanelRoutes,
  update: checkTickets,
  forget(guildId) {
    invalidateTicketConfig(guildId);
    forgetOpenTickets(guildId);
  },
};

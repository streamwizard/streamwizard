import { SERVER_ROUTES } from "@repo/discord-bot-client/contract";
import { cleanUpRoute, serverRoute, type ServerRoute } from "@/http/server-route";
import { answerOrRefuse } from "@/modules/messages/refusal";
import { publishPanel, removePanel } from "@/modules/ticket-panels/publish-panel";

/** What the dashboard asks for the ticket panels of one server. */
export const ticketPanelRoutes: readonly ServerRoute[] = [
  serverRoute(SERVER_ROUTES.publishTicketPanel, async ({ guild, access, body, id }) =>
    answerOrRefuse(await publishPanel({ guild, panelId: id, channelId: body.channelId, userId: access.server.server.user_id })),
  ),
  cleanUpRoute(SERVER_ROUTES.removeTicketPanel, async ({ guild, id }) => answerOrRefuse(await removePanel({ guild, panelId: id }))),
];

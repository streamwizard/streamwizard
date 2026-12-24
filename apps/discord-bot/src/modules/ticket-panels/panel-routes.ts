import { SERVER_ROUTES } from "@repo/discord-bot-client/contract";
import { anyStateRoute, BotRefusalError, NOT_IN_SERVER, serverRoute, type ServerRoute } from "@/http/server-route";
import { answerOrRefuse } from "@/modules/messages/refusal";
import { getServerAccess } from "@/modules/servers/access";
import { publishPanel, removePanel } from "@/modules/ticket-panels/publish-panel";

/** What the dashboard asks for the ticket panels of one server. */
export const ticketPanelRoutes: readonly ServerRoute[] = [
  serverRoute(SERVER_ROUTES.publishTicketPanel, async ({ guild, access, body, id }) =>
    answerOrRefuse(await publishPanel({ guild, panelId: id, channelId: body.channelId, userId: access.server.server.user_id })),
  ),
  // Taking one away starts nothing new, so it also works in a server without a plan.
  anyStateRoute(SERVER_ROUTES.removeTicketPanel, async ({ client, guildId, id }) => {
    const { kind } = await getServerAccess(guildId);
    const guild = client.guilds.cache.get(guildId);
    if (!guild || kind === "own" || kind === "none") throw new BotRefusalError("not_in_server", NOT_IN_SERVER);
    return answerOrRefuse(await removePanel({ guild, panelId: id }));
  }),
];

import { SERVER_ROUTES } from "@repo/discord-bot-client/contract";
import { anyStateRoute, BotRefusalError, NOT_IN_SERVER, serverRoute, type ServerRoute } from "@/http/server-route";
import { deleteMessage, publishMessage } from "@/modules/messages/publish-message";
import { answerOrRefuse } from "@/modules/messages/refusal";
import { getServerAccess } from "@/modules/servers/access";

export const messageRoutes: readonly ServerRoute[] = [
  serverRoute(SERVER_ROUTES.publishMessage, async ({ guild, access, body, id }) =>
    answerOrRefuse(await publishMessage({ guild, id, channelId: body.channelId, userId: access.server.server.user_id })),
  ),
  // Cleaning up also works in a server without a plan.
  anyStateRoute(SERVER_ROUTES.deleteMessage, async ({ client, guildId, id }) => {
    const { kind } = await getServerAccess(guildId);
    const guild = client.guilds.cache.get(guildId);
    if (!guild || kind === "own" || kind === "none") throw new BotRefusalError("not_in_server", NOT_IN_SERVER);
    return answerOrRefuse(await deleteMessage({ guild, id }));
  }),
];

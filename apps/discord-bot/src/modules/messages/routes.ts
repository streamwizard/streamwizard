import { SERVER_ROUTES } from "@repo/discord-bot-client/contract";
import { cleanUpRoute, serverRoute, type ServerRoute } from "@/http/server-route";
import { deleteMessage, publishMessage, takeDownMessage } from "@/modules/messages/publish-message";
import { answerOrRefuse } from "@/modules/messages/refusal";

export const messageRoutes: readonly ServerRoute[] = [
  serverRoute(SERVER_ROUTES.publishMessage, async ({ guild, access, body, id }) =>
    answerOrRefuse(await publishMessage({ guild, id, channelId: body.channelId, userId: access.server.server.user_id })),
  ),
  cleanUpRoute(SERVER_ROUTES.takeDownMessage, async ({ guild, id }) => answerOrRefuse(await takeDownMessage({ guild, id }))),
  cleanUpRoute(SERVER_ROUTES.deleteMessage, async ({ guild, id }) => answerOrRefuse(await deleteMessage({ guild, id }))),
];

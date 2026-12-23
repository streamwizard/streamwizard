import { reportError } from "@repo/sentry";
import { handleStreamOffline } from "@/modules/eventsub/handlers/stream-offline";
import { ChannelUpdateEventSchema } from "@repo/schemas/eventsub/channel";
import {
  StreamOfflineEventSchema,
  StreamOnlineEventSchema,
  type StreamOfflineEvent,
  type StreamOnlineEvent,
} from "@repo/schemas/eventsub/stream";
import { UserAuthorizationRevokeEventSchema } from "@repo/schemas/eventsub/user";
import type { HandlerRegistry } from "@/modules/eventsub/registry";
import { handleStreamOnline } from "@/modules/eventsub/handlers/stream-online";
import { handleChannelUpdate } from "@/modules/eventsub/handlers/channel-update";
import { findHalfDeletedUserId, handleUserAuthorizationRevoke } from "@/modules/eventsub/handlers/user-authorization-revoke";

/**
 * The long handlers (clip sync on stream.offline can page through thousands of
 * clips) run detached so the webhook answers Twitch within its timeout. A
 * detached promise that rejects only reaches Sentry as a bare
 * unhandledRejection, so give each one a context tag and the user.
 */
const detached = (context: string, userId: string, work: Promise<void>) => {
  work.catch((error) => reportError(error, context, { userId }));
};

export const registerTwitchHandlers = (handlers: HandlerRegistry) => {
  // stream offline event
  handlers.registerTwitchHandler(
    "stream.offline",
    async (event: StreamOfflineEvent, context) => {
      detached("eventsub.stream-offline", context.userId, handleStreamOffline(event, context.twitchApi, context.happenedBy));
    },
    StreamOfflineEventSchema,
  );

  // stream online event
  handlers.registerTwitchHandler(
    "stream.online",
    async (event: StreamOnlineEvent, context) => {
      detached("eventsub.stream-online", context.userId, handleStreamOnline(event, context.twitchApi, context.happenedBy));
    },
    StreamOnlineEventSchema,
  );

  // channel update event
  handlers.registerTwitchHandler(
    "channel.update",
    async (event, context) => {
      detached("eventsub.channel-update", context.userId, handleChannelUpdate(event, context.twitchApi));
    },
    ChannelUpdateEventSchema,
  );

  // GDPR: delete all user data when a user revokes app authorization
  handlers.registerTwitchHandler(
    "user.authorization.revoke",
    async (_event, context) => {
      await handleUserAuthorizationRevoke(context.userId, context.happenedBy);
    },
    UserAuthorizationRevokeEventSchema,
    { retryOnFailure: true, findUserId: findHalfDeletedUserId },
  );
};

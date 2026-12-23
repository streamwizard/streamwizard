import { backgroundWork } from "@/lib/background-work";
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
 * clips) run detached so the webhook answers Twitch within its timeout. As
 * background work a failure reaches Sentry with a context tag and the user,
 * and shutdown waits for it.
 */
const detached = (context: string, userId: string, work: Promise<void>) => {
  backgroundWork.run(context, work, { userId });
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

  // GDPR: the account goes 7 days after a user disconnects us (modules/accounts/twitch-disconnects.ts)
  handlers.registerTwitchHandler(
    "user.authorization.revoke",
    async (_event, context) => {
      await handleUserAuthorizationRevoke(context.userId, context.happenedBy);
    },
    UserAuthorizationRevokeEventSchema,
    { retryOnFailure: true, findUserId: findHalfDeletedUserId },
  );
};

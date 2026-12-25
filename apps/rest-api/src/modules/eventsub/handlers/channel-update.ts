import { reportError } from "@repo/sentry";
import { TwitchApi } from "@repo/twitch-api";
import { ChannelUpdateEvent } from "@repo/schemas/eventsub/channel";
import { supabase } from "@repo/supabase";
import { upsertBroadcasterLiveStatus } from "@repo/supabase/queries/stream/live-status";
import { backgroundWork } from "@/lib/background-work";
import { refreshGoLive } from "@/modules/discord-live/posts";
import { discordServersOnChannelUpdate } from "@/modules/discord-servers/stream-events";

export async function handleChannelUpdate(event: ChannelUpdateEvent, twitchApi: TwitchApi) {
  console.log(
    `[Twitch EventSub] Channel update for ${event.broadcaster_user_name}: ${event.title}`,
  );

  // Keep the go-live post in Discord current. Never throws, nothing waits on it.
  backgroundWork.run(
    "eventsub.channel-update.discord-live",
    refreshGoLive(event.broadcaster_user_id, { title: event.title, categoryName: event.category_name }),
  );
  // And the alerts in the servers of streamers, the same way.
  discordServersOnChannelUpdate({
    broadcasterId: event.broadcaster_user_id,
    login: event.broadcaster_user_login,
    name: event.broadcaster_user_name,
    title: event.title || null,
    categoryId: event.category_id || null,
    category: event.category_name || null,
  });

  try {
    await upsertBroadcasterLiveStatus(supabase, {
      broadcaster_id: event.broadcaster_user_id,
      broadcaster_name: event.broadcaster_user_name,
      title: event.title,
      category_id: event.category_id,
      category_name: event.category_name,
      updated_at: new Date().toISOString(),
    });
  } catch (error) {
    reportError(error, "eventsub.channel-update", {
      broadcasterUserId: event.broadcaster_user_id,
    });
  }
}

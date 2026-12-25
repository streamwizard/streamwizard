import { supabase } from "@repo/supabase";
import { listTargetBroadcasterIds, updateTargetBroadcaster } from "@repo/supabase/queries/discord/servers/alerts";
import { TwitchApi } from "@repo/twitch-api";

/** Twitch takes this many people in one request. */
const CHANNELS_PER_REQUEST = 100;

/**
 * The current name, login and picture of every channel a server follows: the
 * alerts link and show them. One that Twitch doesn't give back keeps what we
 * have. Resolves with how many there were.
 */
export async function refreshAlertNames(signal?: AbortSignal): Promise<number> {
  const ids = await listTargetBroadcasterIds(supabase);
  let refreshed = 0;
  for (let at = 0; at < ids.length; at += CHANNELS_PER_REQUEST) {
    for (const user of await new TwitchApi().search.lookupUsers(ids.slice(at, at + CHANNELS_PER_REQUEST))) {
      if (signal?.aborted) return refreshed;
      await updateTargetBroadcaster(supabase, user.id, {
        login: user.login,
        name: user.display_name,
        avatarUrl: user.profile_image_url || null,
      });
      refreshed++;
    }
  }
  return refreshed;
}

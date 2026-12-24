import { supabase } from "@repo/supabase";
import { upsertClips } from "@repo/supabase/queries/clips/clips";
import { resolveBroadcasterUserId } from "@repo/supabase/queries/users/broadcaster-user";
import { getTwitchUserIdByUserId } from "@repo/supabase/queries/users/user";
import { TwitchApi } from "@repo/twitch-api";
import type { TwitchClip } from "@repo/types/helix";
import { formatClipsForDB } from "@/modules/streams/clip-sync";

// What Twitch says about clips we already know: how often they were watched by
// now, and whether they are still there. With the app token, so a streamer's
// expired login changes nothing here. Everything throws when Twitch can't be asked.

/** Helix's own limit. */
const IDS_PER_REQUEST = 100;

/** Twitch can take this long to list a new clip, so a younger one that is missing isn't deleted. The live clip pull counts with the same time. */
const NEW_CLIP_MS = 15 * 60_000;

async function readClips(clipIds: readonly string[]): Promise<TwitchClip[]> {
  const { clips } = new TwitchApi();
  const found: TwitchClip[] = [];
  for (let i = 0; i < clipIds.length; i += IDS_PER_REQUEST) {
    found.push(...(await clips.getClipsByIds(clipIds.slice(i, i + IDS_PER_REQUEST))));
  }
  return found;
}

/** Whether Twitch shows us any clip of this account's channel. */
async function showsClips(userId: string): Promise<boolean> {
  const broadcasterId = await getTwitchUserIdByUserId(supabase, userId);
  if (!broadcasterId) return false;
  const { data } = await new TwitchApi().clips.getClips({ broadcaster_id: broadcasterId, first: 1 });
  return data.length > 0;
}

export interface ClipsAtTwitch {
  /** The clips that are there, with their view counts of now. */
  there: Map<string, TwitchClip>;
  /** The clips that were deleted. One in neither is unknown: too new to be listed, or Twitch shows us no clips at all. */
  deleted: Set<string>;
}

/** Looks up clips from this account's list. */
export async function askTwitchForClips(
  clips: readonly { twitch_clip_id: string; created_at_twitch: string }[],
  userId: string,
): Promise<ClipsAtTwitch> {
  const found = await readClips(clips.map((clip) => clip.twitch_clip_id));
  const there = new Map(found.map((clip) => [clip.id, clip]));
  const missing = clips.filter(
    (clip) => !there.has(clip.twitch_clip_id) && Date.now() - Date.parse(clip.created_at_twitch) > NEW_CLIP_MS,
  );
  // An empty answer is also what Twitch gives where it shows no clips at all.
  const canTell = missing.length > 0 && (there.size > 0 || (await showsClips(userId)));
  return { there, deleted: new Set(canTell ? missing.map((clip) => clip.twitch_clip_id) : []) };
}

/** Saves the view counts these clips have by now. One that Twitch doesn't list keeps the count it had. */
export async function refreshViewCounts(clipIds: readonly string[]): Promise<void> {
  const clips = await readClips(clipIds);
  // A folder can hold clips of somebody else's channel. They stay that channel's.
  for (const broadcasterId of new Set(clips.map((clip) => clip.broadcaster_id))) {
    const userId = await resolveBroadcasterUserId(supabase, broadcasterId);
    if (!userId) continue;
    const ofChannel = clips.filter((clip) => clip.broadcaster_id === broadcasterId);
    await upsertClips(supabase, await formatClipsForDB(ofChannel, userId));
  }
}

import { z } from "zod";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { hideGoneClips, listClipsToLookUp } from "@repo/supabase/queries/clips/gone-clips";
import type { TwitchApi } from "@repo/twitch-api";
import type { TwitchClip } from "@repo/types/helix";

// Finds the clips that were deleted on Twitch. A clip that the sync didn't get
// says nothing by itself: Twitch doesn't list them all for a big channel. So
// those are asked for by id, and only what Twitch then leaves out is hidden.
//
// An answer without a clip isn't always a no either. Twitch can show no clips at
// all where the request comes from, or give only part of them. An answer
// therefore only counts when it holds a clip that is certainly there, and what
// it leaves out is asked for once more.

/** Twitch can take this long to list a new clip, so a younger one that is missing isn't deleted. The live clip pull counts with the same time. */
export const NEW_CLIP_MS = 15 * 60_000;

/** One less than Helix takes, for the clip that is certainly there. */
const IDS_PER_LOOKUP = 99;
/**
 * Per sync, so at most 21 Helix calls on the shared app token. The longest
 * unchecked clips go first, so the next syncs get to the rest.
 */
const MAX_LOOKUPS = 10;
/** One odd answer doesn't hold up the clips after it. More than that, and Twitch has a problem: the next sync goes on. */
const MAX_FAILED_LOOKUPS = 2;

/** Twitch's own category Just Chatting, which always has clips. */
const BUSY_CATEGORY_ID = "509658";

const answerSchema = z.array(z.object({ id: z.string().min(1) }));

/** The clips of `ids` that Twitch has. Throws when the answer can't be trusted. */
async function askFor(ids: string[], knownClipId: string, twitch: TwitchApi): Promise<TwitchClip[]> {
  const clips = await twitch.clips.getClipsByIds([...ids, knownClipId]);
  const answered = answerSchema.safeParse(clips);
  if (!answered.success) throw new Error("Twitch gave clips without an id");
  const asked = new Set([...ids, knownClipId]);
  if (answered.data.some(({ id }) => !asked.has(id))) throw new Error("Twitch gave clips nobody asked for");
  if (!answered.data.some(({ id }) => id === knownClipId)) throw new Error("Twitch left out a clip that is there");
  return clips.filter(({ id }) => id !== knownClipId);
}

/** Which of these clips are there, and which are gone. One in neither is unknown. */
async function lookUp(ids: string[], knownClipId: string, twitch: TwitchApi): Promise<{ there: TwitchClip[]; gone: string[] }> {
  const there = await askFor(ids, knownClipId, twitch);
  const found = new Set(there.map(({ id }) => id));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length === 0) return { there, gone: [] };

  const afterAll = await askFor(missing, knownClipId, twitch);
  // The first answer was only part of it, so this one can be too.
  if (afterAll.length > 0) return { there: [...there, ...afterAll], gone: [] };
  return { there, gone: missing };
}

/** A clip of any channel that is on Twitch now, for an account whose own list came back empty. */
async function findKnownClip(twitch: TwitchApi): Promise<string | undefined> {
  const { data } = await twitch.clips.getClips({ game_id: BUSY_CATEGORY_ID, first: 1 });
  return data[0]?.id;
}

interface SyncedClips {
  /** When the sync began. What Twitch gave after that needs no lookup. */
  startedAt: Date;
  /** A clip the sync got from Twitch. Undefined when it got none. */
  knownClipId: string | undefined;
  /** Saves clips as Twitch gives them, like the sync does. */
  save: (clips: TwitchClip[]) => Promise<void>;
  stopping: AbortSignal;
}

/**
 * Asks Twitch for the account's clips that a sync didn't get. Hides the ones
 * that are gone, and updates the ones that are there, which shows a hidden clip
 * again. Never throws: the sync itself went well.
 */
export async function checkMissingClips(userId: string, twitch: TwitchApi, { startedAt, knownClipId, save, stopping }: SyncedClips): Promise<void> {
  let failed = 0;
  const report = (error: unknown) => reportError(error, "clip-sync.look-up-missing", { user_id: userId });

  try {
    const missing = await listClipsToLookUp(supabase, userId, {
      before: startedAt,
      madeBefore: new Date(Date.now() - NEW_CLIP_MS),
      limit: MAX_LOOKUPS * IDS_PER_LOOKUP,
    });
    if (missing.length === 0) return;
    const known = knownClipId ?? (await findKnownClip(twitch));
    if (!known) return;

    for (let i = 0; i < missing.length && failed < MAX_FAILED_LOOKUPS; i += IDS_PER_LOOKUP) {
      if (stopping.aborted) return;
      try {
        const askedAt = new Date();
        const { there, gone } = await lookUp(missing.slice(i, i + IDS_PER_LOOKUP), known, twitch);
        if (there.length > 0) await save(there);
        if (gone.length > 0) await hideGoneClips(supabase, userId, gone, askedAt);
      } catch (error) {
        failed++;
        report(error);
      }
    }
  } catch (error) {
    report(error);
  }
}

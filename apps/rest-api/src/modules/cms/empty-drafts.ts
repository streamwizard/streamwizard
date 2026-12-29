import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { trashEmptyCmsDrafts } from "@repo/supabase/queries/cms/publishing";
import { createIntervalJob } from "@/lib/interval-job";

/**
 * "Untitled" blog posts, guides and challenges nobody ever put anything in.
 * Once an hour the ones that weren't touched for a day go to the trash, where
 * they can be restored. The database decides which those are, with the draft
 * locked (cms_is_empty_draft): anything written, picked or said about a draft
 * keeps it.
 */
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
const FIRST_SWEEP_DELAY_MS = 4 * 60 * 1000;
const UNTOUCHED_FOR = "1 day";
export const MAX_DRAFTS_PER_SWEEP = 100;

export interface EmptyDraftsDeps {
  /** Trashes up to `limit` empty drafts nobody touched for `untouchedFor`. Resolves to their ids. */
  trash: (untouchedFor: string, limit: number) => Promise<string[]>;
}

export function createEmptyDraftsSweeper(deps: EmptyDraftsDeps) {
  /** The drafts it moved. A run that fails is reported, and the next one tries again. */
  async function sweep(): Promise<string[]> {
    try {
      const ids = await deps.trash(UNTOUCHED_FOR, MAX_DRAFTS_PER_SWEEP);
      if (ids.length) console.log(`[cms-empty-drafts] moved ${ids.length} to the trash: ${ids.join(", ")}`);
      return ids;
    } catch (error) {
      reportError(error, "cms-empty-drafts.sweep");
      return [];
    }
  }

  const job = createIntervalJob({
    name: "cms-empty-drafts",
    firstDelayMs: FIRST_SWEEP_DELAY_MS,
    intervalMs: SWEEP_INTERVAL_MS,
    pass: sweep,
    errorContext: "cms-empty-drafts.sweep",
  });

  return { ...job, sweep: job.run };
}

export const emptyCmsDrafts = createEmptyDraftsSweeper({
  trash: async (untouchedFor, limit) => {
    const { data, error } = await trashEmptyCmsDrafts(supabase, untouchedFor, limit);
    if (error) throw error;
    return data ?? [];
  },
});

import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { deleteEndedCmsPreviewTokens, type CmsPreviewPurpose } from "@repo/supabase/queries/cms/preview";

/**
 * Blog and guide preview links that don't work any more. Once a day the
 * editor's own go a day after they ended, and shared ones after 30 days: until
 * then the page behind them can still say that the link expired or was turned
 * off, instead of a plain 404. A turned-off link goes when it would have
 * expired anyway.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
const SWEEP_INTERVAL_MS = DAY_MS;
const FIRST_SWEEP_DELAY_MS = 3 * 60 * 1000;

const KEEP_ENDED_MS: Record<CmsPreviewPurpose, number> = { editor: DAY_MS, share: 30 * DAY_MS };

export interface EndedPreviewLinksDeps {
  /** Deletes the links of one kind that ended before a moment. Resolves to how many. */
  deleteEnded: (purpose: CmsPreviewPurpose, endedBefore: Date) => Promise<number>;
  now?: () => number;
}

export function createEndedPreviewLinksSweeper(deps: EndedPreviewLinksDeps) {
  const now = deps.now ?? Date.now;
  let timers: ReturnType<typeof setTimeout>[] = [];

  async function sweep(): Promise<Record<CmsPreviewPurpose, number>> {
    const removed = { editor: 0, share: 0 };
    for (const purpose of ["editor", "share"] as const) {
      try {
        removed[purpose] = await deps.deleteEnded(purpose, new Date(now() - KEEP_ENDED_MS[purpose]));
      } catch (error) {
        reportError(error, "cms-preview-links.sweep", { purpose });
      }
    }
    if (removed.editor || removed.share) {
      console.log(`[cms-preview-links] removed ${removed.editor} editor and ${removed.share} shared links`);
    }
    return removed;
  }

  function start(): void {
    if (timers.length) return;
    timers = [setTimeout(sweep, FIRST_SWEEP_DELAY_MS), setInterval(sweep, SWEEP_INTERVAL_MS)];
    for (const timer of timers) timer.unref?.();
  }

  /** Each delete is one statement, so there's no half-done pass to wait for. */
  function stop(): void {
    for (const timer of timers) clearTimeout(timer);
    timers = [];
  }

  return { sweep, start, stop };
}

export const endedPreviewLinks = createEndedPreviewLinksSweeper({
  deleteEnded: async (purpose, endedBefore) => {
    const { count, error } = await deleteEndedCmsPreviewTokens(supabase, purpose, endedBefore);
    if (error) throw error;
    return count ?? 0;
  },
});

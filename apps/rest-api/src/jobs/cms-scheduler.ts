import {
  asContentType,
  contentPath,
  parseFootprint,
  pathsForChange,
  tagsForChange,
  type ContentType,
} from "@repo/cms";
import { checkRow } from "@repo/cms/publish/check-row";
import { trackCmsEvent, trackJobRun, type CmsEvent } from "@repo/metrics";
import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { getCmsContentSummary } from "@repo/supabase/queries/cms/content";
import {
  claimCmsRevalidations,
  finishCmsScheduled,
  deleteCmsRevalidation,
  getCmsLiveSummary,
  getCmsScheduleFailure,
  listDueCmsScheduled,
  queueCmsRevalidation,
  retryCmsRevalidationAt,
  type CmsRevalidation,
} from "@repo/supabase/queries/cms/schedule";
import {
  getPlatformEventIdentity,
  logPlatformEvent,
  type EmitPlatformEventInput,
} from "@repo/supabase/queries/platform/events";
import { env } from "@/env";
import type { ClaimedPost } from "@/jobs/cms-due-results";
import { createIntervalJob } from "@/lib/interval-job";
import { publishDuePost, type DuePost } from "@/modules/cms/due-posts";
import { loadDueVersion } from "@/modules/cms/due-version";

/**
 * Blog and guides, the part that runs on a clock (docs/cms-plan.md §3):
 * - scheduled posts and planned updates whose time has come are checked once more and go live
 *   (modules/cms/due-posts.ts; the database publishes a version only once, so
 *   two replicas are safe), then the site's cached pages are refreshed and the
 *   log channel told.
 * - cache refreshes the site didn't confirm (cms_revalidate_queue, from
 *   web-admin or from here) are retried with backoff. Every cached CMS read
 *   expires after an hour anyway, so a retry older than that is dropped.
 *   Every change queues its refresh in the same transaction, so one is there
 *   too when whoever made it never got to the refresh.
 */
const TICK_MS = 30 * 1000;
const FIRST_TICK_DELAY_MS = 10 * 1000;
const DUE_BATCH = 20;
const RETRY_BATCH = 20;
/** Long enough for one refresh call to time out, short enough to retry soon. */
const RETRY_LEASE_SECONDS = 120;
const RETRY_GIVE_UP_MS = 60 * 60 * 1000;
/** A refresh that keeps failing this often is worth a look: the site may be down. */
const RETRY_REPORT_ATTEMPT = 3;
const REVALIDATE_TIMEOUT_MS = 5_000;

export interface DueResult {
  content_id: string;
  scheduled_by: string | null;
  ok: boolean;
  result: unknown;
  error: string | null;
}

export interface ContentSummary {
  type: ContentType;
  title: string;
  slug: string;
}

export interface RevalidateRequest {
  tags: string[];
  mode: "stale" | "immediate";
  indexNow: string[];
}

export interface CmsSchedulerDeps {
  listDue: (limit: number) => Promise<DuePost[]>;
  /** Checks and publishes one post. Null when there is nothing to tell about it. */
  publishPost: (post: DuePost) => Promise<DueResult | null>;
  /** The post as it is in its draft, or on the site for an update: the draft can be ahead of that. */
  summary: (contentId: string, update: boolean) => Promise<ContentSummary | null>;
  /** When a post that didn't go live should have. */
  missedTime: (contentId: string) => Promise<string | null>;
  /** True when the site confirmed the refresh. */
  revalidate: (request: RevalidateRequest) => Promise<boolean>;
  queue: (request: RevalidateRequest) => Promise<void>;
  claimRetries: (limit: number, leaseSeconds: number) => Promise<CmsRevalidation[]>;
  deleteRetry: (id: number) => Promise<void>;
  retryAt: (id: number, at: Date, error: string) => Promise<void>;
  log: (event: EmitPlatformEventInput) => Promise<void>;
  actor: (userId: string | null) => Promise<{ actor_twitch_username: string | null; actor_avatar_url: string | null }>;
  /** Tells the alerting that due posts were handled. Silence for a few minutes raises an alert. */
  reportRun: () => void;
  /** Counts what went wrong, for the metrics and the alert on missed refreshes. */
  count: (event: CmsEvent) => void;
  /** web-streamwizard's origin, for links in the log channel. */
  siteUrl?: string;
  now?: () => number;
}

export interface CmsTickResult {
  published: number;
  failed: number;
  retried: number;
  dropped: number;
}

/** What a queue row asks for: its own tags, and those of the post it holds from before and after a change. Throws on a type it doesn't know. */
export function queuedRequest(row: CmsRevalidation): RevalidateRequest {
  const before = parseFootprint(row.before);
  const after = parseFootprint(row.after);
  return {
    tags: [...new Set([...row.tags, ...tagsForChange(before, after)])],
    mode: row.mode === "stale" ? "stale" : "immediate",
    indexNow: [...new Set([...row.index_now_paths, ...pathsForChange(before, after)])],
  };
}

/** 1, 2, 4, 8 … minutes, capped at 15. */
export function retryDelayMs(attempts: number): number {
  return Math.min(2 ** Math.max(attempts - 1, 0), 15) * 60 * 1000;
}

export function createCmsScheduler(deps: CmsSchedulerDeps) {
  const now = deps.now ?? Date.now;

  const publicUrl = (type: ContentType, slug: string) =>
    deps.siteUrl ? new URL(contentPath(type, slug), deps.siteUrl).toString() : null;

  /** Refreshes the site for a post that just went live. What doesn't work stays in the queue. */
  async function refreshNow(request: RevalidateRequest, queuedId: number | null): Promise<void> {
    if (request.tags.length === 0) return;
    if (!(await deps.revalidate(request))) {
      // A database from before the queued refresh doesn't have one yet.
      if (queuedId === null) await deps.queue(request);
      return;
    }
    if (queuedId === null) return;
    // Left behind, it only costs one refresh too many.
    await deps
      .deleteRetry(queuedId)
      .catch((error) => reportError(error, "cms-scheduler: delete queued refresh", { id: queuedId }));
  }

  async function handleDue(row: DueResult, update: boolean, result: CmsTickResult): Promise<void> {
    // The post is live by now: not knowing its title must not cost it the refresh.
    const summary = await deps.summary(row.content_id, update).catch((error) => {
      reportError(error, "cms-scheduler: post summary", { contentId: row.content_id });
      return null;
    });
    const published = (row.result ?? {}) as {
      before?: unknown;
      after?: unknown;
      first_publish?: boolean;
      refresh_id?: number | null;
    };
    const before = parseFootprint(published.before);
    const after = parseFootprint(published.after);
    // What went live says its own type and address. Of the rest, null means unknown.
    const type = summary?.type ?? after?.type ?? null;
    const slug = summary?.slug ?? after?.slug ?? "";
    const base = { content_id: row.content_id, content_type: type, title: summary?.title ?? null, slug };

    if (!row.ok) {
      result.failed += 1;
      deps.count("schedule_failed");
      const publishAt = await deps.missedTime(row.content_id).catch((error) => {
        reportError(error, "cms-scheduler: missed time", { contentId: row.content_id });
        return null;
      });
      await deps.log({
        type: "content.schedule_failed",
        actorUserId: row.scheduled_by,
        payload: {
          ...base,
          ...(await deps.actor(row.scheduled_by)),
          publish_at: publishAt,
          error: row.error ?? "unknown error",
          update,
        },
      });
      return;
    }

    result.published += 1;
    const request: RevalidateRequest = {
      tags: tagsForChange(before, after),
      mode: "immediate",
      indexNow: pathsForChange(before, after),
    };
    await refreshNow(request, published.refresh_id ?? null);
    const payload = {
      ...base,
      ...(await deps.actor(row.scheduled_by)),
      url: type && slug ? publicUrl(type, slug) : null,
      scheduled: true,
    };
    await deps.log(
      update
        ? { type: "content.updated", actorUserId: row.scheduled_by, payload: { ...payload, minor_edit: false } }
        : {
            type: "content.published",
            actorUserId: row.scheduled_by,
            payload: { ...payload, first_publish: published.first_publish !== false },
          },
    );
  }

  async function publishDue(result: CmsTickResult, signal: AbortSignal): Promise<void> {
    let broken = false;
    // One at a time, in the order they were planned: a post is checked against
    // what the ones before it left behind. One that fails must not stop the rest.
    for (const post of await deps.listDue(DUE_BATCH)) {
      if (signal.aborted) break; // still due on the next tick
      const context = { contentId: post.content_id };
      const row = await deps.publishPost(post).catch((error) => {
        broken = true;
        reportError(error, "cms-scheduler: publish due post", context);
        return null;
      });
      if (!row) continue;
      // The database has moved it already, so it doesn't come back on the next tick.
      await handleDue(row, post.revision_id !== null, result).catch((error) =>
        reportError(error, "cms-scheduler: handle due post", context),
      );
    }
    // A post that couldn't be handled at all is still due. If that lasts, the silence raises the alert.
    if (!broken) deps.reportRun();
  }

  function readRequest(row: CmsRevalidation): RevalidateRequest | null {
    try {
      return queuedRequest(row);
    } catch (error) {
      reportError(error, "cms-scheduler: queued refresh", { id: row.id });
      return null;
    }
  }

  async function retryRefreshes(result: CmsTickResult, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;
    for (const row of await deps.claimRetries(RETRY_BATCH, RETRY_LEASE_SECONDS)) {
      if (signal.aborted) break; // claimed again once the lease is over
      const request = readRequest(row);
      // Null: a post this version can't read. The next version may.
      if (request && request.tags.length > 0 && (await deps.revalidate(request))) {
        result.retried += 1;
        await deps.deleteRetry(row.id);
        continue;
      }
      if (now() - new Date(row.created_at).getTime() > RETRY_GIVE_UP_MS) {
        // The cached copies have expired by themselves by now.
        result.dropped += 1;
        deps.count("refresh_missed");
        await deps.deleteRetry(row.id);
        continue;
      }
      if (row.attempts === RETRY_REPORT_ATTEMPT) {
        reportError(new Error("CMS cache refresh keeps failing"), "cms-scheduler: revalidate retry", {
          attempts: row.attempts,
          lastError: row.last_error,
        });
      }
      await deps.retryAt(row.id, new Date(now() + retryDelayMs(row.attempts)), "the site didn't confirm the refresh");
    }
  }

  async function run(signal: AbortSignal): Promise<CmsTickResult> {
    const result: CmsTickResult = { published: 0, failed: 0, retried: 0, dropped: 0 };
    // Independent halves: a broken retry queue must not stop posts going live.
    await publishDue(result, signal).catch((error) => reportError(error, "cms-scheduler: publish due"));
    await retryRefreshes(result, signal).catch((error) => reportError(error, "cms-scheduler: retry refreshes"));
    return result;
  }

  const job = createIntervalJob({
    name: "cms-scheduler",
    firstDelayMs: FIRST_TICK_DELAY_MS,
    intervalMs: TICK_MS,
    pass: run,
    onDone: (r) => {
      if (r.published || r.failed || r.dropped) {
        console.log(
          `[cms-scheduler] published ${r.published}, failed ${r.failed}, refreshes retried ${r.retried}, dropped ${r.dropped}`,
        );
      }
    },
    errorContext: "cms-scheduler: tick",
    // cms.scheduler_silent: only a run that could publish counts (reportRun).
    hasOwnAlert: true,
  });

  return { ...job, tick: job.run };
}

async function postRevalidate(request: RevalidateRequest): Promise<boolean> {
  if (!env.NEXT_PUBLIC_BASE_URL || !env.CMS_REVALIDATE_SECRET) return true;
  try {
    const response = await fetch(new URL("/api/revalidate", env.NEXT_PUBLIC_BASE_URL), {
      method: "POST",
      headers: { authorization: `Bearer ${env.CMS_REVALIDATE_SECRET}`, "content-type": "application/json" },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(REVALIDATE_TIMEOUT_MS),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export const cmsScheduler = createCmsScheduler({
  listDue: async (limit) => {
    const { data, error } = await listDueCmsScheduled(supabase, limit);
    if (error) throw error;
    return data ?? [];
  },
  publishPost: (post) =>
    publishDuePost(
      {
        load: (due) => loadDueVersion(supabase, due),
        check: (row) => checkRow(supabase, row, { siteHost: env.NEXT_PUBLIC_BASE_URL ? new URL(env.NEXT_PUBLIC_BASE_URL).host : null }),
        finish: async (input) => {
          const { data, error } = await finishCmsScheduled(supabase, input);
          if (error) throw error;
          return (data?.[0] as ClaimedPost | undefined) ?? null;
        },
      },
      post,
    ),
  summary: async (contentId, update) => {
    const { data, error } = await (update ? getCmsLiveSummary : getCmsContentSummary)(supabase, contentId);
    if (error) throw error;
    return data ? { type: asContentType(data.type), title: data.title, slug: data.slug } : null;
  },
  missedTime: async (contentId) => {
    const { data, error } = await getCmsScheduleFailure(supabase, contentId);
    if (error) throw error;
    return data?.publish_at ?? null;
  },
  revalidate: postRevalidate,
  queue: async (request) => {
    const { error } = await queueCmsRevalidation(supabase, {
      tags: request.tags,
      mode: request.mode,
      indexNowPaths: request.indexNow,
    });
    if (!error) return;
    // Nothing is left to try it again.
    trackCmsEvent("refresh_missed");
    reportError(error, "cms-scheduler: queue revalidate");
  },
  claimRetries: async (limit, leaseSeconds) => {
    const { data, error } = await claimCmsRevalidations(supabase, limit, leaseSeconds);
    if (error) throw error;
    return data ?? [];
  },
  deleteRetry: async (id) => {
    const { error } = await deleteCmsRevalidation(supabase, id);
    if (error) throw error;
  },
  retryAt: async (id, at, lastError) => {
    const { error } = await retryCmsRevalidationAt(supabase, id, at.toISOString(), lastError);
    if (error) throw error;
  },
  log: (event) => logPlatformEvent(supabase, event, "rest-api cms-scheduler"),
  actor: async (userId) => {
    if (!userId) return { actor_twitch_username: null, actor_avatar_url: null };
    try {
      const identity = await getPlatformEventIdentity(supabase, userId);
      return { actor_twitch_username: identity.twitch_username, actor_avatar_url: identity.avatar_url };
    } catch {
      return { actor_twitch_username: null, actor_avatar_url: null };
    }
  },
  reportRun: () => trackJobRun("cms-scheduler"),
  count: trackCmsEvent,
  siteUrl: env.NEXT_PUBLIC_BASE_URL,
});

import { isContentType, type ScheduleFailureCode } from "@repo/cms";
import { rowHasFutureBody, type EditorRow } from "@repo/cms/draft/draft-row";
import { blockingProblems, type ReadinessItem } from "@repo/cms/publish/readiness";
import { settledPost, type ClaimedPost } from "@/modules/cms/due-results";
import type { DueResult } from "@/modules/cms/scheduler";

/**
 * A scheduled post whose time has come: the publish checks run once more on
 * what is about to go live, and the database publishes exactly the version
 * they ran on (cms_finish_scheduled). An edit in between means nothing happens
 * now, and the next tick checks the new version. A planned update to a live
 * post is a stored version, which nobody can edit.
 *
 * What blocks "Publish" in the editor turns the post back into a draft, or
 * cancels the update and leaves the post live as it was. A
 * check that couldn't run says nothing about the post, so that is tried again.
 */

/** For one post. Twenty slow ones still fit in the five minutes before a silent scheduler raises an alert. */
const CHECK_TIMEOUT_MS = 10_000;

export interface DuePost {
  content_id: string;
  lock_version: number;
  /** The planned version of a live post. Null for a first publish. */
  revision_id: string | null;
}

export interface FinishInput {
  contentId: string;
  /** The version that was checked. */
  lockVersion: number;
  revisionId: string | null;
  outcome: "passed" | ScheduleFailureCode;
  problems: string[];
}

export interface DuePostDeps {
  /** What is about to go live. */
  load: (post: DuePost) => Promise<EditorRow | null>;
  /** Throws when something couldn't be looked up. */
  check: (row: EditorRow) => Promise<ReadinessItem[]>;
  /** Null when that version isn't there to finish any more. */
  finish: (input: FinishInput) => Promise<ClaimedPost | null>;
  timeoutMs?: number;
}

type Verdict = Omit<FinishInput, "contentId" | "revisionId"> & { detail: string | null };

async function judge({ load, check }: DuePostDeps, post: DuePost): Promise<Verdict | null> {
  const row = await load(post);
  if (!row) return null;
  const verdict = { lockVersion: row.lock_version, problems: [], detail: null };
  // web-admin can be a deploy ahead. Checking what this version can't read would miss things.
  if (!isContentType(row.type) || rowHasFutureBody(row)) {
    return { ...verdict, outcome: "too_new", detail: "written by a newer deploy" };
  }
  const problems = blockingProblems(await check(row));
  return { ...verdict, problems, outcome: problems.length > 0 ? "not_ready" : "passed" };
}

function messageOf(error: unknown): string {
  // What a Supabase query answers with isn't always an Error.
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === "string" ? message : "unknown error";
}

/** Null when there is nothing to tell: the post gets another try, or someone else moved it. */
export async function publishDuePost(deps: DuePostDeps, post: DuePost): Promise<DueResult | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooSlow = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("the publish checks took too long")), deps.timeoutMs ?? CHECK_TIMEOUT_MS);
  });
  const verdict = await Promise.race([judge(deps, post), tooSlow])
    .catch((error: unknown): Verdict => {
      return { lockVersion: post.lock_version, outcome: "temporary", problems: [], detail: messageOf(error) };
    })
    .finally(() => clearTimeout(timer));
  if (!verdict) return null;

  const { detail, ...finish } = verdict;
  const row = await deps.finish({ contentId: post.content_id, revisionId: post.revision_id, ...finish });
  return row && settledPost({ ...row, detail: row.detail ?? detail }, verdict.problems);
}

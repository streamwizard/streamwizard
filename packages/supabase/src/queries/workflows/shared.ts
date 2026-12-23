import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types/supabase";
import { getTwitchUsernames } from "../users/user";

type DBClient = SupabaseClient<Database>;

/**
 * The public library of shared workflows (`shared_workflows`). A maker reads
 * their own rows (`listShareStates`); everything else is for the service role:
 * the caller first checks who is asking, and hands out only what the page shows. `content` is a `SharedContent` (@repo/workflows/library), to be
 * parsed before use.
 */

/** Newest first; more than this needs pages. */
const LIBRARY_LIMIT = 200;

// The library ------------------------------------------------------------------

export type LibraryWorkflow = {
  id: string;
  slug: string;
  name: string;
  description: string;
  content: Json;
  publishedAt: string;
  /** The maker's Twitch name, only when they chose to show it. */
  maker: string | null;
};

const LIBRARY_COLUMNS = "id, slug, name, description, content, published_at, show_maker, user_id";
type LibraryRow = Pick<Database["public"]["Tables"]["shared_workflows"]["Row"], "id" | "slug" | "name" | "description" | "content" | "published_at" | "show_maker" | "user_id">;

/** The rows without who made them, unless they want to be named. */
async function forLibrary(client: DBClient, rows: LibraryRow[]): Promise<LibraryWorkflow[]> {
  const names = await getTwitchUsernames(client, rows.filter((row) => row.show_maker).map((row) => row.user_id));
  return rows.flatMap(({ id, slug, name, description, content, published_at, show_maker, user_id }) =>
    slug && name && description && content && published_at
      ? [{ id, slug, name, description, content, publishedAt: published_at, maker: show_maker ? (names.get(user_id) ?? null) : null }]
      : [],
  );
}

export async function listLibraryWorkflows(client: DBClient): Promise<LibraryWorkflow[]> {
  const { data, error } = await client
    .from("shared_workflows")
    .select(LIBRARY_COLUMNS)
    .not("published_at", "is", null)
    .order("published_at", { ascending: false })
    .limit(LIBRARY_LIMIT);
  if (error) throw new Error(`Couldn't load the workflow library: ${error.message}`);
  return forLibrary(client, data);
}

export async function getLibraryWorkflow(client: DBClient, slug: string): Promise<LibraryWorkflow | null> {
  const { data, error } = await client.from("shared_workflows").select(LIBRARY_COLUMNS).eq("slug", slug).not("published_at", "is", null).maybeSingle();
  if (error) throw new Error(`Couldn't load a shared workflow: ${error.message}`);
  return data ? ((await forLibrary(client, [data]))[0] ?? null) : null;
}

// The maker's side --------------------------------------------------------------

/** Where one of the user's workflows stands in the library. */
export type ShareState = {
  slug: string | null;
  /** The version the library shows; null when it isn't in there. */
  version: number | null;
  /** The version waiting for review, or null. */
  pendingVersion: number | null;
  /** Why it was refused or taken out. */
  reviewNote: string | null;
  showMaker: boolean;
  /** What the maker wrote last: waiting, else in the library. */
  name: string | null;
  description: string | null;
};

const SHARE_COLUMNS = "workflow_id, slug, version, pending_version, review_note, show_maker, name, description, pending_name, pending_description";

/** On the signed-in user's client. */
export async function listShareStates(client: DBClient, userId: string): Promise<Map<string, ShareState>> {
  const { data, error } = await client.from("shared_workflows").select(SHARE_COLUMNS).eq("user_id", userId).limit(LIBRARY_LIMIT);
  if (error) throw new Error(`Couldn't load what this user shares: ${error.message}`);
  return new Map(
    data.map((row) => [
      row.workflow_id,
      {
        slug: row.slug,
        version: row.version,
        pendingVersion: row.pending_version,
        reviewNote: row.review_note,
        showMaker: row.show_maker,
        name: row.pending_name ?? row.name,
        description: row.pending_description ?? row.description,
      },
    ]),
  );
}

/** Sends a workflow for review. False when it isn't the user's, or `version` isn't its live version anymore. */
export async function submitSharedWorkflow(
  client: DBClient,
  input: { userId: string; workflowId: string; version: number; name: string; description: string; content: Json; showMaker: boolean },
): Promise<boolean> {
  const { data, error } = await client.rpc("submit_shared_workflow", {
    p_user_id: input.userId,
    p_workflow_id: input.workflowId,
    p_version: input.version,
    p_name: input.name,
    p_description: input.description,
    p_content: input.content,
    p_show_maker: input.showMaker,
  });
  if (error) throw new Error(`Couldn't submit a shared workflow: ${error.message}`);
  return data;
}

/** Shows or hides the maker's name, right away. False when they don't share this workflow. */
export async function setShowMaker(client: DBClient, userId: string, workflowId: string, showMaker: boolean): Promise<boolean> {
  const { data, error } = await client.from("shared_workflows").update({ show_maker: showMaker }).eq("workflow_id", workflowId).eq("user_id", userId).select("id");
  if (error) throw new Error(`Couldn't change whether the maker shows: ${error.message}`);
  return data.length > 0;
}

/** Takes a workflow out of the library and the review list. Copies others made stay theirs. */
export async function stopSharingWorkflow(client: DBClient, userId: string, workflowId: string): Promise<void> {
  const { error } = await client.from("shared_workflows").delete().eq("workflow_id", workflowId).eq("user_id", userId);
  if (error) throw new Error(`Couldn't stop sharing a workflow: ${error.message}`);
}

/** Takes everything an account shares out of the library and the review list. Service role. */
export async function stopSharingAllWorkflows(client: DBClient, userId: string): Promise<void> {
  const { error } = await client.from("shared_workflows").delete().eq("user_id", userId);
  if (error) throw new Error(`Couldn't stop sharing workflows: ${error.message}`);
}

// Review (web-admin) --------------------------------------------------------------

export type SharedForReview = {
  id: string;
  submissionId: string;
  submittedAt: string;
  name: string;
  description: string;
  content: Json;
  /** What the library shows now, when this is a change to it. */
  live: { slug: string; name: string; description: string; content: Json } | null;
  maker: { userId: string; twitchName: string | null; shows: boolean };
};

export async function listSharedForReview(client: DBClient): Promise<SharedForReview[]> {
  const { data, error } = await client
    .from("shared_workflows")
    .select("id, user_id, show_maker, slug, name, description, content, pending_name, pending_description, pending_content, submission_id, submitted_at")
    .not("submitted_at", "is", null)
    .order("submitted_at", { ascending: true })
    .limit(50);
  if (error) throw new Error(`Couldn't load shared workflows to review: ${error.message}`);
  const names = await getTwitchUsernames(client, data.map((row) => row.user_id));
  return data.flatMap((row) =>
    row.submission_id && row.submitted_at && row.pending_name && row.pending_description && row.pending_content
      ? [
          {
            id: row.id,
            submissionId: row.submission_id,
            submittedAt: row.submitted_at,
            name: row.pending_name,
            description: row.pending_description,
            content: row.pending_content,
            live: row.slug && row.name && row.description && row.content ? { slug: row.slug, name: row.name, description: row.description, content: row.content } : null,
            maker: { userId: row.user_id, twitchName: names.get(row.user_id) ?? null, shows: row.show_maker },
          },
        ]
      : [],
  );
}

export type PublishedShared = { id: string; slug: string; name: string; publishedAt: string; maker: { userId: string; twitchName: string | null } };

/** What is in the library, for taking something out. */
export async function listPublishedShared(client: DBClient): Promise<PublishedShared[]> {
  const { data, error } = await client
    .from("shared_workflows")
    .select("id, slug, name, published_at, user_id")
    .not("published_at", "is", null)
    .order("published_at", { ascending: false })
    .limit(LIBRARY_LIMIT);
  if (error) throw new Error(`Couldn't load the published shared workflows: ${error.message}`);
  const names = await getTwitchUsernames(client, data.map((row) => row.user_id));
  return data.flatMap(({ id, slug, name, published_at, user_id }) =>
    slug && name && published_at ? [{ id, slug, name, publishedAt: published_at, maker: { userId: user_id, twitchName: names.get(user_id) ?? null } }] : [],
  );
}

export async function countSharedForReview(client: DBClient): Promise<number> {
  const { count, error } = await client.from("shared_workflows").select("id", { count: "exact", head: true }).not("submitted_at", "is", null);
  if (error) throw new Error(`Couldn't count shared workflows to review: ${error.message}`);
  return count ?? 0;
}

/** The name of a submission, or null when it changed or went away since it was opened. */
export async function getSubmissionName(client: DBClient, id: string, submissionId: string): Promise<string | null> {
  const { data, error } = await client.from("shared_workflows").select("pending_name").eq("id", id).eq("submission_id", submissionId).maybeSingle();
  if (error) throw new Error(`Couldn't load a shared workflow to review: ${error.message}`);
  return data?.pending_name ?? null;
}

/** Puts a submission in the library. Null when it changed or went away since it was opened, else its slug. */
export async function approveSharedWorkflow(client: DBClient, input: { id: string; submissionId: string; slug: string }): Promise<string | null> {
  const { data, error } = await client.rpc("approve_shared_workflow", { p_id: input.id, p_submission_id: input.submissionId, p_slug: input.slug });
  if (error) throw new Error(`Couldn't approve a shared workflow: ${error.message}`);
  return data;
}

/** Turns a submission down with a reason for the maker. What the library already shows stays. False when it changed since. */
export async function refuseSharedWorkflow(client: DBClient, input: { id: string; submissionId: string; note: string }): Promise<boolean> {
  const { data, error } = await client
    .from("shared_workflows")
    .update({
      pending_name: null,
      pending_description: null,
      pending_content: null,
      pending_version: null,
      submission_id: null,
      submitted_at: null,
      review_note: input.note,
      reviewed_at: new Date().toISOString(),
    })
    .eq("id", input.id)
    .eq("submission_id", input.submissionId)
    .select("id");
  if (error) throw new Error(`Couldn't refuse a shared workflow: ${error.message}`);
  return data.length > 0;
}

/** Takes a workflow out of the library, with a reason for the maker. False when it isn't in there. */
export async function takeDownSharedWorkflow(client: DBClient, input: { id: string; note: string }): Promise<boolean> {
  const { data, error } = await client
    .from("shared_workflows")
    .update({ name: null, description: null, content: null, version: null, published_at: null, review_note: input.note, reviewed_at: new Date().toISOString() })
    .eq("id", input.id)
    .not("published_at", "is", null)
    .select("id");
  if (error) throw new Error(`Couldn't take down a shared workflow: ${error.message}`);
  return data.length > 0;
}

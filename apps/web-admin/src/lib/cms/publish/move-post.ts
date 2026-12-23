import { revalidatePath } from "next/cache";
import { z } from "zod";
import { contentType, type EditorRow } from "@repo/cms/draft/draft-row";
import { checkRow } from "@repo/cms/publish/check-row";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getCmsContentForEditor } from "@repo/supabase/queries/cms/content";
import { CmsError, throwContentError, type CmsActionResult } from "@/lib/cms/action";
import { blockingMessage } from "@/lib/cms/publish/publish";
import { siteHost } from "@/lib/cms/publish/site-host";
import { actorIdentity } from "@/lib/platform-events";
import { cmsIdSchema, lockVersionSchema } from "@/schemas/cms";

// Server-only: what every action does that moves a post on or off the site, now or later.

const CONTENT_PATH = "/content";
const CALENDAR_PATH = "/content/calendar";
const GONE = "That post doesn't exist anymore, or it's in the trash.";
export const MOVED = "Someone else changed this post. Reload to get their version, then try again.";

export const moveSchema = z.object({ id: cmsIdSchema(GONE), lockVersion: lockVersionSchema });

export interface PublishResult extends CmsActionResult {
  /** The post's new lock version, so the editor can keep saving. */
  lockVersion: number | null;
  /** The live page, when this environment knows the site's URL. */
  url: string | null;
}

export async function loadForMove(id: string, lockVersion: number) {
  const { data: row, error } = await getCmsContentForEditor(supabaseAdmin, id);
  if (error) throw error;
  if (!row || row.deleted_at) throw new CmsError(GONE);
  if (row.lock_version !== lockVersion) throw new CmsError(MOVED);
  // Throws on a type this version doesn't know, before anything moves.
  contentType(row);
  return row;
}

export function throwDbError(error: unknown): never {
  throwContentError(error, { conflict: MOVED, notFound: GONE });
}

/** The editor's publish checks, again on the server: an old tab or a crafted request can't skip them. */
export async function assertPublishable(row: EditorRow): Promise<void> {
  const items = await checkRow(supabaseAdmin, row, {
    siteHost: siteHost(),
    // It doesn't stop anyone from publishing.
    onLinksFailed: (error) => reportError(error, "cms.check-links"),
  });
  const blocked = blockingMessage(items);
  if (blocked) throw new CmsError(blocked);
}

/** What every content.* log line carries about the post and who moved it. */
export async function eventBase(id: string, row: EditorRow, actor: string) {
  return {
    content_id: id,
    content_type: contentType(row),
    title: row.title,
    slug: row.slug,
    ...(await actorIdentity(actor)),
  };
}

export function refreshAdmin(id: string) {
  revalidatePath(CONTENT_PATH);
  revalidatePath(CALENDAR_PATH);
  revalidatePath(`${CONTENT_PATH}/${id}`, "layout");
}

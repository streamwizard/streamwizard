import { NextResponse, type NextRequest } from "next/server";
import { guidSchema } from "@repo/schemas/ids";
import { reportError } from "@repo/sentry";
import { createClient } from "@repo/supabase/next/server";
import { readReaderComments } from "@repo/supabase/queries/reader-comments/readers";
import { hasSessionCookie } from "@/lib/auth";
import { commentsPageNumberSchema, commentsPageSchema, type CommentsPage } from "@/schemas/reader-comments";
import { publicComments } from "@/server/reader-comments/public-comments";

/**
 * GET /api/reader-comments/[contentId]?page=1: the comments under a post, read
 * by the post's own page. A route handler because it answers with JSON a
 * component pages through, and Next runs server actions one at a time.
 *
 * A signed-in reader also gets their own comments that others don't see, so
 * theirs is read with their own session and never cached. Everyone else shares
 * the cached one.
 */

// Never in a browser's or a proxy's cache: it can hold someone's own waiting comments.
const HEADERS = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" };

const CLOSED: CommentsPage = { open: false, has_more: false, viewer: null, comments: [] };

const answer = (body: CommentsPage | { error: string }, status = 200) =>
  NextResponse.json(body, { status, headers: HEADERS });

/** The page as this signed-in reader sees it, or null when they aren't signed in after all. */
async function readAsReader(contentId: string, page: number): Promise<CommentsPage | null> {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getClaims();
  if (!auth?.claims.sub) return null;
  const { data, error } = await readReaderComments(supabase, contentId, page);
  if (error) throw error;
  return commentsPageSchema.parse(data);
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ contentId: string }> }) {
  const contentId = guidSchema.safeParse((await params).contentId);
  const page = commentsPageNumberSchema.safeParse(request.nextUrl.searchParams.get("page") ?? "1");
  if (!contentId.success || !page.success) return answer({ error: "Bad request" }, 400);
  const id = contentId.data.toLowerCase();

  if (!(await publicComments.isOpen(id))) return answer(CLOSED);
  try {
    const own = (await hasSessionCookie()) ? await readAsReader(id, page.data) : null;
    const comments = own ?? (await publicComments.read(id, page.data));
    return comments ? answer(comments) : answer({ error: "Couldn't load the comments" }, 503);
  } catch (error) {
    reportError(error, "reader-comments.read-own");
    return answer({ error: "Couldn't load the comments" }, 503);
  }
}

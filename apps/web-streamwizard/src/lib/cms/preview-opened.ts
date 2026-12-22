import "server-only";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { markCmsPreviewOpened } from "@repo/supabase/queries/cms/preview";
import { crawlerName } from "@/lib/seo/crawler-log";

// "Last opened" on a shared preview link, so the admin who sent it can see it
// gets used. A time and nothing else: no address, no count. The page runs this
// after it has answered, so it can't hold the preview up or break it.

/** One write per link per this long: the time only has to be about right. */
const NOTE_EVERY_MS = 10 * 60 * 1000;

/** WhatsApp fetches a pasted link too, and doesn't call itself a bot like the others do. */
const LINK_PREVIEW = /^whatsapp\//i;

export interface OpenedLink {
  id: string;
  purpose: string;
  lastOpenedAt: string | null;
}

export async function notePreviewOpened(link: OpenedLink, userAgent: string | null, now: Date = new Date()): Promise<void> {
  if (link.purpose !== "share") return;
  // Chat apps fetch a link when it's pasted. Nobody has opened it then.
  if (crawlerName(userAgent) || (userAgent && LINK_PREVIEW.test(userAgent))) return;
  const since = new Date(now.getTime() - NOTE_EVERY_MS);
  if (link.lastOpenedAt && new Date(link.lastOpenedAt) > since) return;
  try {
    const { error } = await markCmsPreviewOpened(supabaseAdmin, link.id, now, since);
    if (error) throw error;
  } catch (error) {
    reportError(error, "cms.preview-opened", { linkId: link.id });
  }
}

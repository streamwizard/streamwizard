"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import {
  moderateReaderComment,
  setReaderBlocked,
  setReaderCommentsOpen,
} from "@repo/supabase/queries/reader-comments/admin";
import { logged } from "@/lib/admin-log/logged";
import { CmsError, parseCmsInput, requireCmsAdmin, toCmsActionError, type CmsActionResult } from "@/lib/cms/action";
import { cmsIdSchema } from "@/schemas/cms";

// What admins decide about comments readers leave on the site. The rules are in
// the database (migrations 20261228160000 and 20270211100000); here is what the
// admin is told.
// The site picks a change up within about a minute.

const COMMENT_GONE = "That comment is gone. Its writer may have deleted it.";
const POST_GONE = "That post doesn't exist anymore.";
const PAGE = "/content/reader-comments";

const decisionSchema = z.object({
  id: cmsIdSchema(COMMENT_GONE),
  action: z.enum(["approve", "hide", "delete"]),
  /** The status on the admin's screen. */
  expected: z.enum(["waiting", "visible", "hidden"]),
  /** When the comment on the admin's screen was posted, as the list gave it. Says which comment they read. */
  postedAt: z.iso.datetime({ offset: true, error: COMMENT_GONE }),
});
const blockSchema = z.object({ userId: cmsIdSchema("That account is gone."), blocked: z.boolean() });
const openSchema = z.object({ contentId: cmsIdSchema(POST_GONE), open: z.boolean() });

const REFUSED: Record<string, string> = {
  gone: COMMENT_GONE,
  changed: "Another admin was here first. Reload to see what they did.",
  blocked: "Its writer is blocked. Unblock them first.",
};

export async function moderateReaderCommentAction(input: z.input<typeof decisionSchema>): Promise<CmsActionResult> {
  try {
    const actorId = await requireCmsAdmin();
    const decision = parseCmsInput(decisionSchema, input);
    await logged(actorId, `reader-comments.${decision.action}`, { target: decision.id }, async () => {
      const { data, error } = await moderateReaderComment(supabaseAdmin, { ...decision, actorId });
      if (error) throw error;
      // Also after a refusal: what is on the screen isn't true anymore.
      revalidatePath(PAGE);
      if (data !== "done") throw REFUSED[data] ? new CmsError(REFUSED[data]) : new Error(`unknown answer ${data}`);
    });
    return { error: null };
  } catch (error) {
    return toCmsActionError(error, "moderate reader comment", "Couldn't save that. Try again.");
  }
}

export async function setReaderBlockedAction(input: z.input<typeof blockSchema>): Promise<CmsActionResult> {
  try {
    const actorId = await requireCmsAdmin();
    const { userId, blocked } = parseCmsInput(blockSchema, input);
    await logged(actorId, blocked ? "reader-comments.block" : "reader-comments.unblock", { userId }, async () => {
      const { data, error } = await setReaderBlocked(supabaseAdmin, userId, blocked, actorId);
      if (error) throw error;
      revalidatePath(PAGE);
      if (!data) throw new CmsError("That account is gone.");
    });
    return { error: null };
  } catch (error) {
    return toCmsActionError(error, "block reader", "Couldn't save that. Try again.");
  }
}

/** Turns the comments of one post on or off, right away: it isn't part of the draft. */
export async function setReaderCommentsOpenAction(input: z.input<typeof openSchema>): Promise<CmsActionResult> {
  try {
    const actorId = await requireCmsAdmin();
    const { contentId, open } = parseCmsInput(openSchema, input);
    await logged(actorId, open ? "reader-comments.open" : "reader-comments.close", { target: contentId }, async () => {
      const { data, error } = await setReaderCommentsOpen(supabaseAdmin, contentId, open, actorId);
      if (error) throw error;
      if (data === "gone") throw new CmsError(POST_GONE);
      if (data !== "done") throw new CmsError("Challenges don't have comments.");
    });
    return { error: null };
  } catch (error) {
    return toCmsActionError(error, "open reader comments", "Couldn't save that. Try again.");
  }
}

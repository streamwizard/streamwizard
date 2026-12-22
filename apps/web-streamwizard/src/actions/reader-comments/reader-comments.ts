"use server";

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  deleteOwnReaderComment,
  postReaderComment,
  reportReaderComment,
} from "@repo/supabase/queries/reader-comments/readers";
import type { Database } from "@repo/supabase";
import { ActionError, toActionError, zodErrorMessage } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { commentIdSchema, newCommentSchema, type NewCommentInput } from "@/schemas/reader-comments";
import type { ActionResponse } from "@/types/actions";

// Posting, deleting and reporting a comment under a post. Everything runs with
// the reader's own session, and the database decides (migration
// 20261228150000): who may post, whether it waits, how often. This only turns
// its answer into words.

const SIGNED_OUT = "You're signed out. Sign in again, then try once more.";
const BLOCKED = "You can't comment here anymore.";

const REFUSED: Record<string, string> = {
  signed_out: SIGNED_OUT,
  blocked: BLOCKED,
  no_twitch: "Comments go under your Twitch name, and your account has none.",
  closed: "Comments are closed on this post.",
  too_fast: "That's a lot in a short time. Give it a while, then try again.",
  too_many_waiting: "Three of your comments are still waiting for us. You can write more once we've read one.",
  gone: "That comment is gone.",
  own: "That's your own comment. You can delete it.",
};

/** Runs a job for the signed-in reader and turns whatever went wrong into a sentence. */
async function asReader<T>(tag: string, job: (supabase: SupabaseClient<Database>) => Promise<T>): Promise<ActionResponse<T>> {
  try {
    const ctx = await tryAuthContext();
    if (!ctx) throw new ActionError(SIGNED_OUT);
    return { success: true, data: await job(ctx.supabase) };
  } catch (error) {
    return { success: false, error: toActionError(error, `reader-comments.${tag}`, "That didn't work. Try again?") };
  }
}

function refused(answer: string): Error {
  return REFUSED[answer] ? new ActionError(REFUSED[answer]) : new Error(`unknown answer ${answer}`);
}

/** Posts a comment. "waiting" means that an admin reads it before anyone else can. */
export async function postReaderCommentAction(
  input: NewCommentInput,
): Promise<ActionResponse<{ state: "visible" | "waiting"; body: string }>> {
  return asReader("post", async (supabase) => {
    const parsed = newCommentSchema.safeParse(input);
    if (!parsed.success) throw new ActionError(zodErrorMessage(parsed.error, "That didn't work. Try again?"));
    const { data, error } = await postReaderComment(supabase, parsed.data);
    if (error) throw error;
    if (data !== "visible" && data !== "waiting") throw refused(data);
    return { state: data, body: parsed.data.body };
  });
}

/** Deletes one of your own comments. Also fine when it was gone already. */
export async function deleteReaderCommentAction(commentId: string): Promise<ActionResponse> {
  return asReader("delete", async (supabase) => {
    const id = commentIdSchema.safeParse(commentId);
    if (!id.success) throw refused("gone");
    const { error } = await deleteOwnReaderComment(supabase, id.data);
    if (error) throw error;
  });
}

/** Reports someone else's comment to our admins. */
export async function reportReaderCommentAction(commentId: string): Promise<ActionResponse> {
  return asReader("report", async (supabase) => {
    const id = commentIdSchema.safeParse(commentId);
    if (!id.success) throw refused("gone");
    const { data, error } = await reportReaderComment(supabase, id.data);
    if (error) throw error;
    if (data !== "reported") throw refused(data);
  });
}

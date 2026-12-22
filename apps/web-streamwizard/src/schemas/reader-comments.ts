import { z } from "zod";
import { guidSchema, uuidSchema } from "@repo/schemas/ids";

// Comments readers leave under a post. The database refuses a text that isn't
// clean (migration 20261228140000); this cleans it, so nobody gets an error
// for something they can't see.

/** Counted in characters as people see them typed, like the database does: an emoji isn't two. */
export const COMMENT_MAX_LENGTH = 1000;
const COMMENT_MAX_LINE_BREAKS = 30;
export const COMMENTS_MAX_PAGE = 50;

/** What the function strip_hidden_characters drops, and why, is written there. reader-comments.test.ts keeps the two the same. */
export const HIDDEN_CHARACTERS =
  /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B\u200E\u200F\u2028-\u202E\u2060-\u206F\u2800\u3164\uFEFF\uFFA0\uFFF0-\uFFFB\u{E0000}-\u{E0FFF}]/gu;
const LONE_SURROGATES = /\p{Surrogate}/gu;
/** Accents and vowel marks stacked on one letter. No language needs more than four. */
const STACKED_MARKS = /(\p{M}{4})\p{M}+/gu;
/** Something to read, not only joiners and blanks. */
const VISIBLE = /[^\s\u200C\u200D\uFE00-\uFE0F]/u;

export function cleanCommentText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(LONE_SURROGATES, "")
    .replace(HIDDEN_CHARACTERS, "")
    .normalize("NFC")
    .replace(STACKED_MARKS, "$1")
    .replace(/[^\S\n]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const commentLength = (text: string): number => [...text].length;

export const commentTextSchema = z
  .string()
  // Far over what fits, so cleaning never has to work through a whole book.
  .max(20_000, "That's too long for a comment.")
  .transform(cleanCommentText)
  .refine((text) => VISIBLE.test(text), "Write something first.")
  .refine((text) => commentLength(text) <= COMMENT_MAX_LENGTH, `Keep it under ${COMMENT_MAX_LENGTH} characters.`)
  .refine((text) => text.split("\n").length - 1 <= COMMENT_MAX_LINE_BREAKS, "That's a lot of line breaks. Take a few out.");

export const newCommentSchema = z.object({ id: uuidSchema, contentId: guidSchema, body: commentTextSchema });
export type NewCommentInput = z.input<typeof newCommentSchema>;

export const commentIdSchema = guidSchema;
export const commentsPageNumberSchema = z.coerce.number().int().min(1).max(COMMENTS_MAX_PAGE);

const commentSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** Written by one of our admins. */
  team: z.boolean(),
  body: z.string(),
  posted_at: z.string(),
  /** Anything but "visible" is only ever your own comment. */
  state: z.enum(["visible", "waiting", "hidden"]),
  mine: z.boolean(),
});

/** What read_reader_comments answers and /api/reader-comments passes on. Fields it doesn't name are dropped. */
export const commentsPageSchema = z.object({
  open: z.boolean(),
  has_more: z.boolean(),
  /** Who is signed in. name is null for an account without Twitch. */
  viewer: z.object({ name: z.string().nullable(), blocked: z.boolean() }).nullable(),
  comments: z.array(commentSchema),
});

export type ReaderComment = z.output<typeof commentSchema>;
export type CommentsPage = z.output<typeof commentsPageSchema>;

import { z } from "zod";

// What the CMS editor (web-admin) and the draft preview in its pane
// (web-streamwizard) tell each other with postMessage. The two sit on different
// origins and are deployed separately, so a side drops a kind it doesn't know
// and copes without an answer. A message can make the other side refresh, say
// what is on screen, or point at a place in the post: that moves the cursor,
// scrolls or marks, and never changes content. It never carries the link's
// token, and no more of the draft than the start of the block it points at.

const shownSchema = z.discriminatedUnion("page", [
  /** The draft as it was at this lock_version. */
  z.object({ page: z.literal("draft"), lockVersion: z.number().int().min(0) }),
  /** The version readers see now. */
  z.object({ page: z.literal("live") }),
  /** The link ran out or was turned off. */
  z.object({ page: z.literal("stopped") }),
]);

/** How much of a block's text goes along, to know it again. */
export const START_LENGTH = 80;
// Far more than a post can have.
const indexSchema = z.number().int().min(0).max(10_000);
const startSchema = z.string().max(START_LENGTH);

/**
 * A place in a post, on the page and in the editor. `start` is what the block
 * or title starts with. For an image or a video: which one it is.
 */
const postPlaceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("field"), field: z.enum(["title", "summary", "coverAssetId"]) }),
  /** The title of a guide section. */
  z.object({ kind: z.literal("section"), section: indexSchema, start: startSchema }),
  /** A block in the text: child indexes from the root, and its type. No section: the body or intro. */
  z.object({
    kind: z.literal("block"),
    section: indexSchema.optional(),
    path: z.array(indexSchema).min(1).max(20),
    node: z.string().max(40),
    start: startSchema,
  }),
]);

/** From the preview to the editor. */
export const previewMessageSchema = z.discriminatedUnion("kind", [
  /** It listens from now on. `live`: this site also has a page for the live version, at <link>/live. */
  z.object({ kind: z.literal("preview:ready"), live: z.boolean().default(false) }),
  /** This is on screen now. */
  z.object({ kind: z.literal("preview:shown"), shows: shownSchema }),
  /** Someone clicked this. The editor goes there. */
  z.object({ kind: z.literal("preview:pick"), place: postPlaceSchema }),
]);

/** From the editor to the preview. */
export const editorMessageSchema = z.discriminatedUnion("kind", [
  /** Get the draft again, without loading the page again. */
  z.object({ kind: z.literal("preview:refresh") }),
  /** The cursor is here. Null before it was anywhere. An editor that says this also takes a pick. */
  z.object({ kind: z.literal("preview:point"), place: postPlaceSchema.nullable() }),
]);

export type PostPlace = z.infer<typeof postPlaceSchema>;
export type PreviewShown = z.infer<typeof shownSchema>;
export type PreviewMessage = z.infer<typeof previewMessageSchema>;
export type EditorMessage = z.infer<typeof editorMessageSchema>;

interface Sender {
  /** The window the other side is in. */
  window: unknown;
  /** Its exact origin. */
  origin: string;
}

/** The message, when it comes from this window and this origin and is one we know. Null otherwise. */
export function readMessage<T>(
  schema: z.ZodType<T>,
  event: Pick<MessageEvent, "source" | "origin" | "data">,
  from: Sender,
): T | null {
  // A window that is gone reads as null, on both sides of the comparison.
  if (!from.window || event.source !== from.window || event.origin !== from.origin) return null;
  return schema.safeParse(event.data).data ?? null;
}

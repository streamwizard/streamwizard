import { z } from "zod";

// What the CMS editor (web-admin) and the draft preview in its pane
// (web-streamwizard) tell each other with postMessage. The two sit on different
// origins and are deployed separately, so a side drops a kind it doesn't know
// and copes without an answer. A message can make the other side refresh or say
// what is on screen. It never carries the link's token or text from the draft.

const shownSchema = z.discriminatedUnion("page", [
  /** The draft as it was at this lock_version. */
  z.object({ page: z.literal("draft"), lockVersion: z.number().int().min(0) }),
  /** The version readers see now. */
  z.object({ page: z.literal("live") }),
  /** The link ran out or was turned off. */
  z.object({ page: z.literal("stopped") }),
]);

/** From the preview to the editor. */
export const previewMessageSchema = z.discriminatedUnion("kind", [
  /** It listens from now on. `live`: this site also has a page for the live version, at <link>/live. */
  z.object({ kind: z.literal("preview:ready"), live: z.boolean().default(false) }),
  /** This is on screen now. */
  z.object({ kind: z.literal("preview:shown"), shows: shownSchema }),
]);

/** From the editor to the preview. */
export const editorMessageSchema = z.discriminatedUnion("kind", [
  /** Get the draft again, without loading the page again. */
  z.object({ kind: z.literal("preview:refresh") }),
]);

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

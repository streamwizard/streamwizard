import type { Doc } from "@repo/cms";
import { emptyDraft, type ContentDraft, type DraftSection } from "@/lib/cms/draft";

/** A text of one paragraph. */
export const doc = (text: string): Doc => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

/** An id that ends in this number, the same every time. */
export const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;

export const section = (number: number, text = `Text ${number}`, title = `Section ${number}`): DraftSection => ({
  id: id(number),
  title,
  anchor: `section-${number}`,
  body: doc(text),
});

/** A guide with an introduction and sections 1 to 3. */
export const guideOf = (change: Partial<ContentDraft> = {}): ContentDraft => ({
  ...emptyDraft(),
  title: "Guide",
  body: doc("Introduction"),
  sections: [section(1), section(2), section(3)],
  ...change,
});

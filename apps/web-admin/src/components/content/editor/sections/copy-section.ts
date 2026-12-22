import { extractText, sanitizeDoc } from "@repo/cms";
import type { DraftSection } from "@/lib/cms/draft";
import { ownClipboardSerializer } from "@/lib/cms/editor/own-clipboard";
import { sectionSchema } from "@/components/content/editor/blocks/readable";

/**
 * A section as if it was selected and copied in the editor: its title as an H2,
 * then its text. Pasting it in any post keeps its images, videos and callouts.
 */
export function sectionClipboard(section: Pick<DraftSection, "title" | "body">): { html: string; text: string } {
  const title = section.title.trim();
  const heading = { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: title }] };
  const doc = sanitizeDoc({ type: "doc", content: [...(title ? [heading] : []), ...section.body.content] }).doc;
  const schema = sectionSchema();
  const holder = document.createElement("div");
  holder.appendChild(ownClipboardSerializer(schema).serializeFragment(schema.nodeFromJSON(doc).content));
  // What ProseMirror adds itself: these are whole blocks, not the end of one and the start of another.
  holder.firstElementChild?.setAttribute("data-pm-slice", "0 0 []");
  return { html: holder.innerHTML, text: extractText(doc) };
}

/** Rejects when the browser doesn't allow it. */
export async function copySection(section: Pick<DraftSection, "title" | "body">): Promise<void> {
  const { html, text } = sectionClipboard(section);
  const blob = (type: string, value: string) => new Blob([value], { type });
  await navigator.clipboard.write([
    new ClipboardItem({ "text/html": blob("text/html", html), "text/plain": blob("text/plain", text) }),
  ]);
}

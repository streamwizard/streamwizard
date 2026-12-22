import { detectSource, parseEmbedUrl, sanitizeHref, type Embed } from "@repo/cms";
import { looksLikeMarkdown } from "@repo/cms/markdown/markdown-html";
import { isOwnClipboard } from "@/lib/cms/editor/own-clipboard";
import { isCmsImageType } from "@/lib/cms/media/media";

// What a paste or a drop is. Most apps put the same thing on the clipboard in
// several forms at once, so this is decided in one place, from all of them.
// Pure: blocks/paste.ts reads the clipboard and carries the plan out.

export interface PasteInput {
  html: string;
  text: string;
  files: readonly { name: string; type: string }[];
  /** The language VS Code puts next to code it copied. */
  codeLanguage?: string | null;
  /** Where it lands. "emptyParagraph" only when a video could stand there instead. */
  place: "code" | "emptyParagraph" | "text";
  /** It would replace words that are selected. */
  overWords: boolean;
  /** Pasted without formatting (Ctrl+Shift+V). */
  plain?: boolean;
}

export type PastePlan =
  /** Copied from this editor: left exactly as it is. */
  | { kind: "own" }
  /** One address over selected words: they become the link. */
  | { kind: "link"; href: string }
  | { kind: "embed"; embed: Embed; href: string }
  /** Which of the files to upload, and what to say about the others. */
  | { kind: "images"; use: number[]; refused: string[] }
  | { kind: "markdown" }
  | { kind: "html" }
  | { kind: "text" };

/** Whether markup has words of its own, and isn't just a picture. */
function hasWords(html: string): boolean {
  const words = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(style|script|title|xml)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<[^>]*>|&nbsp;|&#160;/g, "");
  return words.trim() !== "";
}

/** The address when that is all there is. */
function onlyAddress(text: string): string | null {
  const address = text.trim();
  return /^https?:\/\/\S+$/i.test(address) ? sanitizeHref(address) : null;
}

/** Markup that says nothing the plain text doesn't: lines and colours, as a code editor or a chat copies them. */
function isBare(html: string): boolean {
  return (
    detectSource(html) === "html" &&
    !/<(h[1-6]|[uo]l|li|a|b|strong|i|em|s|del|table|pre|code|img|blockquote)\b/i.test(html)
  );
}

export function planPaste(input: PasteInput): PastePlan {
  const { html, text, files, codeLanguage, place, overWords, plain } = input;
  if (text && (plain || place === "code")) return { kind: "text" };
  if (isOwnClipboard(html)) return { kind: "own" };

  // Word and Excel add a picture of the text they copy. A browser that copies
  // a picture adds its tag and sometimes its address, but no words.
  const pictures = files.length > 0 && !(text.trim() && hasWords(html));

  const href = pictures ? null : onlyAddress(text);
  if (href && overWords) return { kind: "link", href };
  const embed = href && place === "emptyParagraph" ? parseEmbedUrl(href) : null;
  if (href && embed) return { kind: "embed", embed, href };

  if (pictures) {
    const use = files.flatMap((file, index) => (isCmsImageType(file.type) ? [index] : []));
    return { kind: "images", use, refused: files.filter((file) => !isCmsImageType(file.type)).map(refusal) };
  }

  const isCode = Boolean(codeLanguage) && codeLanguage !== "markdown";
  if (!isCode && (!html || codeLanguage === "markdown" || isBare(html)) && looksLikeMarkdown(text)) {
    return { kind: "markdown" };
  }
  return { kind: html ? "html" : "text" };
}

/** What to do instead with a file the editor can't take, by its extension. */
const INSTEAD: readonly [RegExp, string][] = [
  [/^(hei[cf]|tiff?|bmp|jxl|raw|dng)$/, "Save it as JPG first."],
  [/^(svg|psd|ai|ico)$/, "Save it as PNG first."],
  [/^(mp4|mov|webm|mkv|avi|m4v)$/, "Put the video on YouTube or Twitch, then paste its link."],
  [/^docx$/, 'Use "Import a Word file" in the toolbar.'],
];

/** "photo.heic can't be added. Save it as JPG first." */
function refusal({ name }: { name: string }): string {
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  const instead = INSTEAD.find(([pattern]) => pattern.test(extension))?.[1];
  return `${name || "That file"} can't be added. ${instead ?? "Use a JPG, PNG, WebP, AVIF or GIF image."}`;
}

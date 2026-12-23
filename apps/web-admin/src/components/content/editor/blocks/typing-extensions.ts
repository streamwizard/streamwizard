import StarterKit from "@tiptap/starter-kit";
import { MAX_HEADING_LEVEL, MIN_HEADING_LEVEL, sanitizeHref } from "@repo/cms";
import { CurlyQuotes } from "./curly-quotes";
import { MarkdownRules, REPLACED_RULES } from "./markdown-rules";
import { UndoRule } from "./undo-rule";

const ALLOWED_LEVELS = Array.from(
  { length: MAX_HEADING_LEVEL - MIN_HEADING_LEVEL + 1 },
  (_, i) => MIN_HEADING_LEVEL + i,
) as (2 | 3 | 4)[];

/** Tiptap's standard text blocks and marks, without the typing rules that ours replace. */
const TextBlocks = StarterKit.extend({
  addExtensions() {
    return (this.parent?.() ?? []).map((one) =>
      REPLACED_RULES.has(one.name) ? one.extend({ addInputRules: () => [] }) : one,
    );
  },
}).configure({
  heading: { levels: ALLOWED_LEVELS },
  underline: false,
  link: {
    openOnClick: false,
    autolink: true,
    defaultProtocol: "https",
    isAllowedUri: (url) => sanitizeHref(url) !== null,
    HTMLAttributes: { rel: "noopener", target: null },
  },
});

/** Text blocks and marks, and what typing makes of them: Markdown shortcuts and curly quotes. */
export const typingExtensions = [TextBlocks, MarkdownRules, CurlyQuotes, UndoRule];

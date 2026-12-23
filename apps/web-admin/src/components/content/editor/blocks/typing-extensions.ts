import type { Mark } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { MAX_HEADING_LEVEL, MIN_HEADING_LEVEL, sanitizeHref } from "@repo/cms";
import { isGuid } from "@repo/schemas/ids";
import { CurlyQuotes } from "./curly-quotes";
import { MarkdownRules, REPLACED_RULES } from "./markdown-rules";
import { UndoRule } from "./undo-rule";

const ALLOWED_LEVELS = Array.from(
  { length: MAX_HEADING_LEVEL - MIN_HEADING_LEVEL + 1 },
  (_, i) => MIN_HEADING_LEVEL + i,
) as (2 | 3 | 4)[];

/** On a link: the id of the post it goes to. A copy keeps it, so it still finds the post after a rename. */
const postId = {
  default: null,
  parseHTML: (element: HTMLElement) => {
    const id = element.getAttribute("data-post-id");
    return isGuid(id) ? id : null;
  },
  renderHTML: ({ postId: id }: Record<string, unknown>) => (id ? { "data-post-id": id } : {}),
};

/** Tiptap's standard text blocks and marks, without the typing rules that ours replace, and with post ids on links. */
const TextBlocks = StarterKit.extend({
  addExtensions() {
    return (this.parent?.() ?? []).map((one) => {
      if (one.name === "link")
        return (one as Mark).extend({
          addAttributes() {
            return { ...this.parent?.(), postId };
          },
        });
      return REPLACED_RULES.has(one.name) ? one.extend({ addInputRules: () => [] }) : one;
    });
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

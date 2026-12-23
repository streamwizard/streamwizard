import { Extension, InputRule, markInputRule, wrappingInputRule } from "@tiptap/core";
import type { MarkType, Schema } from "@tiptap/pm/model";
import { CALLOUT_VARIANTS, MAX_HEADING_LEVEL, MIN_HEADING_LEVEL, normaliseHref } from "@repo/cms";

// Markdown that becomes formatting while it is typed, where Tiptap has no rule
// for it or one that doesn't fit this page. MARKDOWN in lib/cms/shortcuts lists
// everything that works, Tiptap's own included. A rule only gets the text of the
// block the caret is in.

/** The extensions whose own rules these replace. */
export const REPLACED_RULES: ReadonlySet<string> = new Set(["bold", "italic", "strike", "heading", "orderedList"]);

/** Text between two signs. Unlike Tiptap's: also after a bracket or a quote, and not the stars in "2 * 3 * 4". */
const between = (sign: string) => {
  const mark = sign.replace(/\*/g, "\\*");
  return new RegExp(`(?<=^|[\\s([{"'“‘])${mark}(?!\\s)([^${sign[0]}]+)(?<!\\s)${mark}$`);
};
const marked = (type: MarkType, ...signs: string[]) => signs.map((sign) => markInputRule({ find: between(sign), type }));

/** "## " and so on. The title is the only h1, so "# " makes the largest heading there is, like a paste does. */
const headingRule = ({ nodes }: Schema) =>
  new InputRule({
    find: /^(#{1,6})\s$/,
    handler: ({ state, range, match }) => {
      const heading = nodes.heading!;
      const $start = state.doc.resolve(range.from);
      const { parent } = $start;
      if (!$start.node(-1).canReplaceWith($start.index(-1), $start.indexAfter(-1), heading)) return null;
      const level = Math.min(MAX_HEADING_LEVEL, Math.max(MIN_HEADING_LEVEL, match[1]!.length));
      // A heading that gets another level keeps its anchor.
      const attrs = parent.type === heading ? { ...parent.attrs, level } : { level };
      state.tr.delete(range.from, range.to).setBlockType(range.from, range.from, heading, attrs);
    },
  });

/** "1. " or "1) ". A number a list can't start at, starts at 1: that is what a save makes of it. */
const orderedListRule = ({ nodes }: Schema) => {
  const startOf = (digits: string) => (Number(digits) >= 1 && Number(digits) <= 10_000 ? Number(digits) : 1);
  return wrappingInputRule({
    find: /^(\d+)[.)]\s$/,
    type: nodes.orderedList!,
    getAttributes: (match) => ({ start: startOf(match[1]!) }),
    joinPredicate: (match, list) => list.childCount + Number(list.attrs.start) === Number(match[1]),
  });
};

/** "[!TIP] " at the start of a quote, as on GitHub. The quote becomes the callout. */
const calloutRule = ({ nodes }: Schema) =>
  new InputRule({
    find: /^\[!(note|tip|warning)\]\s$/i,
    handler: ({ state, range, match }) => {
      const $start = state.doc.resolve(range.from);
      if ($start.node(-1).type !== nodes.blockquote || $start.index(-1) !== 0) return null;
      const name = match[1]!.toLowerCase();
      const variant = CALLOUT_VARIANTS.find((one) => one === name) ?? "info";
      state.tr.delete(range.from, range.to).setNodeMarkup($start.before(-1), nodes.callout, { variant });
    },
  });

/** Not an image: those come from the media library. The address can have a pair of brackets in it. */
const LINK = /(?<!!)\[([^[\]\n]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)$/;

/** "[text](address)", with an address the link dialog takes too. */
const linkRule = ({ marks }: Schema) =>
  new InputRule({
    find: (text) => {
      const match = text.endsWith(")") ? LINK.exec(text) : null;
      const href = match?.[1]!.trim() ? normaliseHref(match[2]!) : null;
      return match && href ? { index: match.index, text: match[0], data: { href, length: match[1]!.length } } : null;
    },
    handler: ({ state: { tr }, range, match }) => {
      const { href, length } = match.data as { href: string; length: number };
      const text = { from: range.from + 1, to: range.from + 1 + length };
      // Inline code can't be a link, and then the address would be lost.
      if (tr.doc.rangeHasMark(text.from, text.to, marks.code!)) return null;
      const end = range.from + length;
      // What is typed next looks like the bracket did, and isn't in the link.
      const marksAfter = tr.doc.resolve(range.to).marks().filter((mark) => mark.type !== marks.link);
      tr.delete(text.to, range.to)
        .delete(range.from, text.from)
        .removeMark(range.from, end, marks.link)
        .addMark(range.from, end, marks.link!.create({ href }))
        .setStoredMarks(marksAfter);
    },
  });

export const MarkdownRules = Extension.create({
  name: "cmsMarkdownRules",
  addInputRules() {
    const { schema } = this.editor;
    const { bold, italic, strike } = schema.marks;
    return [
      headingRule(schema),
      orderedListRule(schema),
      calloutRule(schema),
      ...marked(bold!, "**", "__"),
      ...marked(italic!, "*", "_"),
      ...marked(strike!, "~~"),
      linkRule(schema),
    ];
  },
});

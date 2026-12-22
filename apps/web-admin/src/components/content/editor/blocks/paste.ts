import { Extension, type Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { ResolvedPos } from "@tiptap/pm/model";
import { AllSelection, Plugin, PluginKey, Selection, TextSelection, type EditorState } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { toast } from "sonner";
import { cleanPastedHtml, type PasteReport } from "@repo/cms";
import { isOwnClipboard } from "@/lib/cms/editor/own-clipboard";
import { markdownToHtml } from "@/lib/cms/editor/paste-markdown";
import { planPaste, type PasteInput, type PastePlan } from "@/lib/cms/editor/paste-plan";

// Everything that is pasted or dropped into the editor comes through here.
// What it is gets decided by planPaste; this reads the clipboard and does it.

export interface PasteOptions {
  /** Image files for the upload dialog, what to say about the other files, and where the images go. */
  onImages: (files: File[], refused: string[], pos: number) => void;
  /** Opens the media library, for images that couldn't come along. */
  onAddImages: () => void;
}

/** Long enough to read, and to reach the button. */
const UNDO_MS = 10_000;

export const Paste = Extension.create<PasteOptions>({
  name: "cmsPaste",
  // Before Tiptap's link and code block, which each look at a paste too.
  priority: 1100,

  addOptions() {
    return { onImages: () => {}, onAddImages: () => {} };
  },

  addProseMirrorPlugins() {
    const { editor, options } = this;
    /** What the cleaner changed about the HTML being pasted right now. */
    let report: PasteReport | null = null;
    const takeReport = () => {
      const taken = report;
      report = null;
      return taken;
    };
    /** Shift is held, so Ctrl+V means "without formatting". Shift+Insert is a normal paste. */
    let shift = false;

    /** True when it is done here. False leaves the rest to ProseMirror. */
    const receive = (view: EditorView, data: DataTransfer | null, dropAt: ResolvedPos | null): boolean => {
      // pasteHTML and pasteText come through here again, without data.
      if (!data) return false;
      const cleaned = takeReport();
      const { selection } = view.state;
      const $at = dropAt ?? caretOf(view.state);
      const overWords =
        !dropAt &&
        (selection instanceof TextSelection || selection instanceof AllSelection) &&
        view.state.doc.textBetween(selection.from, selection.to).trim() !== "";
      const files = [...data.files];
      const text = data.getData("text/plain") || data.getData("text/uri-list").trim();
      const plan = planPaste({
        html: data.getData("text/html"),
        text,
        files,
        codeLanguage: codeLanguage(data),
        place: placeOf($at),
        overWords,
        plain: !dropAt && shift,
      });
      switch (plan.kind) {
        case "link":
          editor.commands.setLink({ href: plan.href });
          // Code can't be a link. Then the address replaces it, like any other text.
          return view.state.doc.rangeHasMark(selection.from, selection.to, view.state.schema.marks.link!);
        case "embed":
          insertVideo(editor, $at, plan);
          return true;
        case "images": {
          const usable = plan.use.map((index) => files[index]!);
          options.onImages(usable, plan.refused, $at.pos);
          return true;
        }
        case "markdown":
          pasteMarkdown(editor, text, dropAt);
          reportImages(takeReport(), options.onAddImages);
          return true;
        case "html":
          reportPaste(cleaned, options.onAddImages);
          return false;
        case "own":
        case "text":
          return false;
      }
    };

    return [
      new Plugin({
        key: new PluginKey("cmsPaste"),
        props: {
          // Google Docs' and Word's own markup, tidied before ProseMirror parses
          // it: what the schema drops afterwards can no longer be explained to
          // the writer, and pasted images are only visible here.
          transformPastedHTML: (html) => {
            if (isOwnClipboard(html)) return html;
            const cleaned = cleanPastedHtml(html);
            report = cleaned.report;
            return cleaned.html;
          },
          handlePaste: (view, event) => receive(view, event.clipboardData, null),
          handleDrop: (view, event, _slice, moved) => {
            const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
            if (moved || !at) return false;
            return receive(view, event.dataTransfer, view.state.doc.resolve(at.pos));
          },
          handleDOMEvents: {
            keydown: (_view, event) => {
              shift = event.shiftKey && event.key !== "Insert";
              return false;
            },
            keyup: (_view, event) => {
              shift = event.shiftKey;
              return false;
            },
          },
        },
      }),
    ];
  },
});

function codeLanguage(data: DataTransfer): string | null {
  try {
    const { mode } = JSON.parse(data.getData("vscode-editor-data")) as { mode?: unknown };
    return typeof mode === "string" ? mode : null;
  } catch {
    return null;
  }
}

/** Where a paste starts. A new, empty post is selected as a whole until something is typed in it. */
function caretOf({ doc, selection }: EditorState): ResolvedPos {
  const untouched = selection instanceof AllSelection && doc.childCount === 1 && doc.content.size === 2;
  return untouched ? doc.resolve(1) : selection.$from;
}

function placeOf($pos: ResolvedPos): PasteInput["place"] {
  const { parent, depth } = $pos;
  if (parent.type.spec.code) return "code";
  if (depth === 0 || parent.type.name !== "paragraph" || parent.content.size > 0) return "text";
  // A list item can't be only a video, and in a table it would be unreadably small.
  const around = $pos.node(-1).type.name;
  return around === "doc" || around === "callout" ? "emptyParagraph" : "text";
}

/** Puts a video in place of the empty paragraph at `$pos`, with the caret on the line below it. */
function insertVideo(editor: Editor, $pos: ResolvedPos, { embed, href }: Extract<PastePlan, { kind: "embed" }>) {
  const { nodes, marks } = editor.schema;
  const video = nodes.embed!.create(embed);
  const tr = closeHistory(editor.state.tr).replaceWith($pos.before(), $pos.after(), video);
  const after = $pos.before() + video.nodeSize;
  if (!tr.doc.resolve(after).nodeAfter?.isTextblock) tr.insert(after, nodes.paragraph!.create());
  editor.view.dispatch(tr.setSelection(Selection.near(tr.doc.resolve(after))).scrollIntoView());
  editor.view.focus();

  toast.message("Added as a video.", {
    duration: UNDO_MS,
    action: {
      label: "Keep as link",
      onClick: () => {
        if (editor.isDestroyed) return;
        // Found again by itself: the writer may have gone on above it.
        const { doc, schema, tr: swap } = editor.state;
        doc.descendants((node, pos) => {
          if (node !== video) return;
          const link = schema.text(href, [marks.link!.create({ href })]);
          swap.replaceWith(pos, pos + node.nodeSize, nodes.paragraph!.create(null, link));
        });
        if (swap.docChanged) editor.view.dispatch(swap);
      },
    },
  });
}

/** Pastes Markdown as what it stands for. "Keep as text" is there until the next edit. */
function pasteMarkdown(editor: Editor, text: string, dropAt: ResolvedPos | null) {
  const { view } = editor;
  // A step of its own in the history, so taking it back takes back only this.
  const tr = closeHistory(view.state.tr);
  if (dropAt) tr.setSelection(Selection.near(dropAt));
  view.dispatch(tr);
  view.pasteHTML(markdownToHtml(text));
  view.focus();

  const id = toast.message("Formatted from Markdown.", {
    duration: UNDO_MS,
    action: {
      label: "Keep as text",
      onClick: () => {
        if (editor.isDestroyed) return;
        editor.commands.undo();
        view.pasteText(text);
        view.focus();
      },
    },
  });
  const hide = () => {
    editor.off("update", hide);
    toast.dismiss(id);
  };
  editor.on("update", hide);
}

function reportImages(report: PasteReport | null, onAddImages: () => void) {
  const count = report?.images.length ?? 0;
  if (count === 0) return;
  toast.warning(
    count === 1
      ? "One image didn't come along: images live in the media library."
      : `${count} images didn't come along: images live in the media library.`,
    { action: { label: "Add images", onClick: onAddImages } },
  );
}

/** What the writer is told about a paste that didn't arrive whole. */
function reportPaste(report: PasteReport | null, onAddImages: () => void) {
  reportImages(report, onAddImages);
  if (report && report.headingsRemapped > 0) {
    const where = report.source === "google-docs" ? "Google Docs" : report.source === "word" ? "Word" : "the page";
    toast.message(`Pasted from ${where}. Headings were matched to this page's levels.`);
  }
}

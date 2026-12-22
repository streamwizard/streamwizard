"use client";

import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { Bold, Heading2, Heading3, Italic, Link as LinkIcon } from "lucide-react";
import { toast } from "sonner";
import {
  parseEmbedUrl,
  sanitizeDoc,
  type ContentType,
  type Doc,
} from "@repo/cms";
import { Button, Input, Toolbar } from "@repo/ui";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/shared/responsive-dialog";
import { useOutsideText } from "@/hooks/use-outside-text";
import { blocksFor, takesChallengeBlocks, type BlockId } from "@/lib/cms/editor/blocks";
import { canLink } from "@/lib/cms/editor/link-edits";
import { sameContent } from "@/lib/cms/editor/same-content";
import { isShortcut } from "@/lib/cms/shortcuts";
import { cn } from "@/lib/utils";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import { FormField } from "../form-field";
import { ImagePickerDialog } from "../image-picker-dialog";
import { ImageUploadDialog } from "../image-upload-dialog";
import { ImagesUploadDialog } from "../images-upload-dialog";
import { BlockHandle } from "@/components/content/editor/blocks/block-handle";
import { BlockInserter, insertBlock } from "@/components/content/editor/blocks/block-inserter";
import { useEditorWorkspace, type EditorDialog } from "./editor-workspace";
import { useLocked } from "./lockable";
import { LinkDialog } from "@/components/content/editor/dialogs/link-dialog";
import { ImportDocxDialog } from "@/components/content/editor/dialogs/import-docx-dialog";
import { CheckMarks } from "@/components/content/editor/blocks/check-marks";
import { cmsExtensions } from "@/components/content/editor/blocks/extensions";
import { FloatingBars, focusNextBar } from "@/components/content/editor/blocks/floating-bar";
import { LinkBar } from "@/components/content/editor/blocks/link-bar";
import { Paste } from "@/components/content/editor/blocks/paste";
import { ReadOnly } from "@/components/content/editor/blocks/read-only";
import { SlashMenu, SlashMenuList, type SlashMenuState } from "@/components/content/editor/blocks/slash-menu";
import { TableBar } from "@/components/content/editor/blocks/table-bar";
import { EditorToolbar } from "@/components/content/editor/toolbar/editor-toolbar";
import { ToolButton } from "@/components/content/editor/toolbar/tool-button";
import { CHALLENGE_BLOCK_TYPES } from "@/lib/cms/editor/challenge-nodes";

// Room for the header and the toolbar that stay at the top of the screen: the
// caret must not end up behind them. The same 7rem as in globals.css, which is
// what the browser itself scrolls by.
const BELOW_TOOLBAR = { top: 112, right: 0, bottom: 5, left: 0 };

// Prose styles for the editing surface. The public site has its own; these
// only need to make the structure (headings, lists, quotes) obvious.
const SURFACE =
  "min-h-64 px-4 py-3 text-sm leading-7 focus:outline-none " +
  "[&_:is(h2,h3,h4)]:scroll-mt-4 [&_h2]:mt-6 [&_h2]:text-xl [&_h2]:font-semibold [&_h3]:mt-5 [&_h3]:text-lg [&_h3]:font-semibold [&_h4]:mt-4 [&_h4]:font-semibold " +
  "[&_p]:my-2 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-6 " +
  "[&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:pl-4 [&_blockquote]:text-muted-foreground " +
  "[&_a]:text-primary [&_a]:underline [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 " +
  "[&_pre]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-3 [&_pre_code]:bg-transparent [&_pre_code]:p-0 " +
  "[&_hr]:my-6 [&_table]:my-3 [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:p-2 [&_th]:border [&_th]:bg-muted [&_th]:p-2 [&_th]:text-left " +
  "[&_.is-editor-empty:first-child::before]:pointer-events-none [&_.is-editor-empty:first-child::before]:float-left [&_.is-editor-empty:first-child::before]:h-0 " +
  "[&_.is-editor-empty:first-child::before]:text-muted-foreground [&_.is-editor-empty:first-child::before]:content-[attr(data-placeholder)]";

function EmbedDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const uid = useId();
  const [url, setUrl] = useState("");

  const insert = () => {
    const embed = parseEmbedUrl(url);
    if (!embed) return void toast.error("Paste a YouTube video, Twitch clip or Twitch VOD link.");
    editor.chain().focus().insertContent({ type: "embed", attrs: embed }).run();
    onClose();
  };

  return (
    <ResponsiveDialog open onOpenChange={(open) => !open && onClose()}>
      <ResponsiveDialogContent className="sm:max-w-md">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Embed a video</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>YouTube videos, Twitch clips and Twitch VODs.</ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            insert();
          }}
        >
          <FormField label="Link" htmlFor={`${uid}-url`}>
            <Input
              id={`${uid}-url`}
              value={url}
              autoFocus
              placeholder="https://clips.twitch.tv/…"
              onChange={(event) => setUrl(event.target.value)}
            />
          </FormField>
        </form>
        <ResponsiveDialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={insert} disabled={!url.trim()}>
            Embed
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

/** The node the picker and an upload insert: one image, with the asset's own alt text. */
function imageNode(asset: CmsMediaItem) {
  return {
    type: "image",
    attrs: {
      assetId: asset.id,
      alt: asset.decorative ? "" : asset.alt,
      decorative: asset.decorative,
      src: asset.url,
      width: asset.width,
      height: asset.height,
    },
  };
}

// Kept outside the component: a new object would redraw the menu on every render.
const ABOVE = { placement: "top" } as const;
const BELOW = { placement: "bottom" } as const;

/** Bold, italic and link right at the selection, so formatting doesn't mean a trip to the toolbar. */
function SelectionMenu({ editor, onLink }: { editor: Editor; onLink: () => void }) {
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      link: e.isActive("link"),
      h2: e.isActive("heading", { level: 2 }),
      h3: e.isActive("heading", { level: 3 }),
      table: e.isActive("table"),
    }),
  });
  const chain = () => editor.chain().focus();
  return (
    <BubbleMenu
      editor={editor}
      // Above a table is the table's own bar.
      options={state.table ? BELOW : ABOVE}
      shouldShow={({ editor: e, view, from, to }) =>
        // Hidden once focus leaves the editor (a dialog opened, the writer clicked away).
        view.hasFocus() &&
        from !== to &&
        !["image", "embed", "codeBlock", ...CHALLENGE_BLOCK_TYPES].some((type) => e.isActive(type))
      }
    >
      <Toolbar label="Format selection" className="flex gap-0.5 rounded-lg border bg-popover p-1 shadow-md">
        <ToolButton label="Bold" icon={Bold} active={state.bold} onClick={() => chain().toggleBold().run()} />
        <ToolButton label="Italic" icon={Italic} active={state.italic} onClick={() => chain().toggleItalic().run()} />
        <ToolButton label="Link" icon={LinkIcon} active={state.link} onClick={onLink} />
        <span className="mx-0.5 my-1.5 w-px bg-border" aria-hidden />
        <ToolButton
          label="Heading 2"
          icon={Heading2}
          active={state.h2}
          onClick={() => chain().toggleHeading({ level: 2 }).run()}
        />
        <ToolButton
          label="Heading 3"
          icon={Heading3}
          active={state.h3}
          onClick={() => chain().toggleHeading({ level: 3 }).run()}
        />
      </Toolbar>
    </BubbleMenu>
  );
}

/**
 * The one toolbar of a workspace, sticky above the writing column. It works
 * on whichever editor was focused last.
 */
export const WorkspaceToolbar = memo(function WorkspaceToolbar({ onFind }: { onFind: () => void }) {
  const workspace = useEditorWorkspace();
  const locked = useLocked();
  const active = workspace?.active;
  if (!active) return <div className="h-[3.375rem] rounded-lg border md:h-[2.625rem]" aria-hidden />;
  return (
    <fieldset disabled={locked} className="contents">
      <EditorToolbar
        key={active.id}
        editor={active.editor}
        blocks={active.blocks}
        onImage={() => active.open("image")}
        onLink={() => active.open("link")}
        onEmbed={() => active.open("embed")}
        onImport={() => active.open("docx")}
        onFind={onFind}
        className="rounded-lg border shadow-xs"
      />
    </fieldset>
  );
});

interface RichTextEditorProps {
  /**
   * Starting content. The editor owns it from then on. Another text than the
   * ones it gave to `onChange` replaces what is in it, without an undo step.
   */
  initial: Doc;
  /** Keep it the same between renders, or typing anywhere renders this editor again. */
  onChange: (doc: Doc) => void;
  placeholder: string;
  label: string;
  /** The guide section this is the text of. */
  section?: number;
  /** The kind of post whose body this is: a challenge's body also offers the challenge blocks. */
  contentType?: ContentType;
  /** Takes no edits, for as long as this is true. Shows what this version can read of `initial`. */
  readOnly?: boolean;
  className?: string;
}

/** An editor, and what puts a text from somewhere else in it. Typing gives it a new `initial` each time, so only this renders. */
export const RichTextEditor = memo(function RichTextEditor({ initial, onChange, ...props }: RichTextEditorProps) {
  const [first] = useState(initial);
  const [editor, setEditor] = useState<Editor | null>(null);
  const ownText = useOutsideText(editor, initial);
  const giveText = useCallback(
    (text: Doc) => {
      ownText(text);
      onChange(text);
    },
    [ownText, onChange],
  );
  return <TextEditor {...props} initial={first} onChange={giveText} onEditor={setEditor} />;
});

const TextEditor = memo(function TextEditor({
  initial,
  onChange,
  onEditor,
  placeholder,
  label,
  section,
  contentType,
  readOnly = false,
  className,
}: RichTextEditorProps & { onEditor: (editor: Editor | null) => void }) {
  const id = useId();
  const workspace = useEditorWorkspace();
  const register = workspace?.register;
  const focusWorkspace = workspace?.focus;
  const [opened, setDialog] = useState<EditorDialog | null>(null);
  const [slash, setSlash] = useState<SlashMenuState | null>(null);
  // Images pasted or dropped in: they need alt text before they can upload.
  const [received, setIncoming] = useState<{ files: File[]; refused: string[]; pos: number } | null>(null);
  const editorRef = useRef<Editor | null>(null);
  // Out of the way while nothing can be put in the text, and back with what was filled in after that.
  const dialog = readOnly ? null : opened;
  const incoming = readOnly ? null : received;

  // Every callback here is a stable setState, so the extensions can be built
  // once: useEditor takes them at mount and never looks again.
  const receiveImages = useCallback((files: File[], refused: string[], pos: number) => {
    if (files.length > 0) setIncoming({ files, refused, pos });
    else toast.warning(refused.join(" "), { duration: 10_000 });
  }, []);
  const pickBlock = useCallback((instance: Editor, id: BlockId) => insertBlock(instance, id, setDialog), []);
  const blocks = useMemo(() => blocksFor(contentType), [contentType]);
  const extensions = useMemo(
    () => [
      ...cmsExtensions(placeholder, { challenge: takesChallengeBlocks(contentType) }),
      ReadOnly,
      CheckMarks,
      SlashMenu.configure({ onChange: setSlash, onPick: pickBlock, blocks }),
      Paste.configure({ onImages: receiveImages, onAddImages: () => setDialog("image") }),
    ],
    [placeholder, pickBlock, receiveImages, contentType, blocks],
  );
  const editor = useEditor({
    extensions,
    // One block it doesn't know and Tiptap shows nothing at all, so those are left out.
    content: readOnly ? sanitizeDoc(initial).doc : initial,
    editable: !readOnly,
    immediatelyRender: false,
    editorProps: {
      attributes: { class: SURFACE, "aria-label": label },
      scrollThreshold: BELOW_TOOLBAR,
      scrollMargin: BELOW_TOOLBAR,
      handleKeyDown: (view, event) => {
        if (!isShortcut(event, "link")) return false;
        // Everywhere else this opens the admin search, which listens further up the page.
        event.stopPropagation();
        if (view.editable && canLink(view.state)) setDialog("link");
        return true;
      },
    },
    // The empty line to go on writing on, in an empty post or under an image, comes with the first change of any
    // kind. Without this one that is the first click, which then lands before the line is there.
    onCreate: ({ editor: e }) => e.view.dispatch(e.state.tr.setMeta("addToHistory", false)),
    // A plain copy: ProseMirror keeps node attributes (image ids, heading
    // levels, callout variants, link targets) in null-prototype objects, which
    // React can't send to a server action. They'd arrive as "$T" placeholders
    // and the save would drop or reset every one of them.
    onUpdate: ({ editor: e, transaction }) => {
      if (sameContent(transaction.before, e.state.doc)) return;
      onChange(structuredClone(e.getJSON()) as Doc);
    },
  });
  useLayoutEffect(() => onEditor(editor), [editor, onEditor]);

  // Before the next key press, which would be lost.
  useLayoutEffect(() => {
    if (editor && !editor.isDestroyed && editor.options.editable === readOnly) editor.setEditable(!readOnly);
  }, [editor, readOnly]);

  useEffect(() => {
    editorRef.current = editor;
    if (!editor || !register || !focusWorkspace) return;
    const unregister = register({ id, label, section, editor, blocks, open: setDialog });
    const onFocus = () => focusWorkspace(id);
    editor.on("focus", onFocus);
    return () => {
      editor.off("focus", onFocus);
      unregister();
    };
  }, [editor, register, focusWorkspace, id, label, section, blocks]);

  const insertImages = (assets: CmsMediaItem[], pos?: number) => {
    const chain = editorRef.current?.chain().focus();
    if (!chain) return;
    const nodes = assets.map(imageNode);
    if (pos === undefined) return void chain.insertContent(nodes).run();
    // Text may have moved while the alt text was written: stay inside the document.
    const size = editorRef.current!.state.doc.content.size;
    chain.insertContentAt(Math.min(pos, size), nodes).run();
  };
  // One image has the roomier dialog, where it can also be swapped for another.
  const single = incoming?.files.length === 1 && incoming.refused.length === 0 ? incoming : null;

  // Gone while one of this editor's dialogs is open, so they can't float over it.
  const floating = editor && !readOnly && !dialog && !incoming ? editor : null;

  return (
    <div className={cn("rounded-lg border bg-background", className)} onKeyDown={focusNextBar}>
      {editor && !workspace && (
        <EditorToolbar
          editor={editor}
          blocks={blocks}
          onImage={() => setDialog("image")}
          onLink={() => setDialog("link")}
          onEmbed={() => setDialog("embed")}
          onImport={() => setDialog("docx")}
        />
      )}
      {floating && <SelectionMenu editor={floating} onLink={() => setDialog("link")} />}
      {floating && <BlockInserter editor={floating} blocks={blocks} onDialog={setDialog} />}
      {editor && !readOnly && slash && <SlashMenuList editor={editor} state={slash} />}
      {editor && !readOnly && <BlockHandle editor={editor} />}
      <EditorContent editor={editor} />
      {floating && (
        <FloatingBars editor={floating}>
          <LinkBar editor={floating} onEdit={() => setDialog("link")} />
          <TableBar editor={floating} />
        </FloatingBars>
      )}

      {editor && dialog === "link" && (
        <LinkDialog editor={editor} onClose={() => setDialog(null)} />
      )}
      {editor && dialog === "embed" && <EmbedDialog editor={editor} onClose={() => setDialog(null)} />}
      {editor && dialog === "docx" && <ImportDocxDialog editor={editor} onClose={() => setDialog(null)} />}
      <ImagePickerDialog
        open={dialog === "image"}
        onOpenChange={(open) => !open && setDialog(null)}
        purpose="content"
        onPick={(asset) => insertImages([asset])}
      />
      <ImageUploadDialog
        open={single !== null}
        initialFile={single?.files[0]}
        onOpenChange={(open) => !open && setIncoming(null)}
        purpose="content"
        onUploaded={(asset) => single && insertImages([asset], single.pos)}
      />
      {incoming && !single && (
        <ImagesUploadDialog
          files={incoming.files}
          refused={incoming.refused}
          onClose={() => setIncoming(null)}
          onUploaded={(assets) => insertImages(assets, incoming.pos)}
        />
      )}
    </div>
  );
});

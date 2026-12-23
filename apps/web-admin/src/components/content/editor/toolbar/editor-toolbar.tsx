"use client";

import { useEditorState, type Editor } from "@tiptap/react";
import {
  Bold,
  ChevronDown,
  Code,
  FileUp,
  Film,
  ImagePlus,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  Megaphone,
  MessageSquarePlus,
  Minus,
  Quote,
  Redo,
  Search,
  SquareCode,
  Strikethrough,
  Table as TableIcon,
  Undo,
} from "lucide-react";
import {
  Button,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
  Toolbar,
  ToolbarItem,
  useIsMac,
} from "@repo/ui";
import { useWideScreen } from "@/hooks/use-wide-screen";
import { removeCallout } from "@/lib/cms/editor/block-edits";
import type { BlockOption } from "@/lib/cms/editor/blocks";
import { canLink } from "@/lib/cms/editor/link-edits";
import { activeTextStyle, TEXT_STYLES, textStyleLabel, type TextStyle, type TextStyleId } from "@/lib/cms/editor/text-styles";
import { describeShortcut } from "@/lib/cms/shortcuts";
import { cn } from "@/lib/utils";
import { escapeToText } from "@/components/content/editor/blocks/floating-bar";
import { insertBlock } from "@/components/content/editor/blocks/block-inserter";
import { ChallengeInsertMenu } from "@/components/content/editor/blocks/challenge/challenge-insert-menu";
import { CODE_LANGUAGES } from "@/components/content/editor/blocks/extensions";
import { MenuShortcut } from "@/components/content/menu-shortcut";
import { useLocked } from "@/components/content/editor/lockable";
import { BlockActionsMenu } from "./block-actions-menu";
import { useMenuToText } from "./focus-text";
import { ToolButton } from "./tool-button";

/** The one control a writer looks for first, in words rather than H2/H3. */
function TextStyleMenu({
  editor,
  active,
  onPick,
}: {
  editor: Editor;
  active: TextStyleId;
  onPick: (style: TextStyle) => void;
}) {
  const menu = useMenuToText(editor);
  return (
    <DropdownMenu onOpenChange={menu.onOpenChange}>
      <ToolbarItem>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            className="h-11 justify-between gap-1 px-2 text-sm md:h-8 md:w-40"
            aria-label={`Text style: ${textStyleLabel(active)}`}
          >
            <span className="truncate">{textStyleLabel(active)}</span>
            <ChevronDown className="size-4 shrink-0 opacity-60" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
      </ToolbarItem>
      <DropdownMenuContent align="start" className="w-56" onCloseAutoFocus={menu.onCloseAutoFocus}>
        {TEXT_STYLES.map((style) => (
          <DropdownMenuCheckboxItem
            key={style.id}
            checked={style.id === active}
            onSelect={() => {
              menu.onPick();
              onPick(style);
            }}
            className={cn(
              "min-h-11 md:min-h-8",
              style.id === "h2" ? "text-base font-semibold" : style.id === "h3" && "font-semibold",
            )}
          >
            {style.label}{" "}
            <MenuShortcut name={style.id} />
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const DIVIDER = <span className="mx-1 h-5 w-px bg-border" aria-hidden />;

export function EditorToolbar({
  editor,
  blocks,
  onImage,
  onLink,
  onEmbed,
  onImport,
  onFind,
  onComment,
  className,
}: {
  editor: Editor;
  /** What this editor offers (blocksFor): the challenge blocks get their own menu. */
  blocks: readonly BlockOption[];
  onImage: () => void;
  onLink: () => void;
  onEmbed: () => void;
  onImport: () => void;
  onFind?: () => void;
  onComment?: () => void;
  className?: string;
}) {
  // First in the row there, or undoing a slip means scrolling past everything else.
  const onPhone = useWideScreen() === false;
  const locked = useLocked();
  const mac = useIsMac();
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      h2: e.isActive("heading", { level: 2 }),
      h3: e.isActive("heading", { level: 3 }),
      h4: e.isActive("heading", { level: 4 }),
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      strike: e.isActive("strike"),
      code: e.isActive("code"),
      link: e.isActive("link"),
      canLink: canLink(e.state),
      bulletList: e.isActive("bulletList"),
      orderedList: e.isActive("orderedList"),
      blockquote: e.isActive("blockquote"),
      codeBlock: e.isActive("codeBlock"),
      language: (e.getAttributes("codeBlock").language as string | null) ?? "",
      callout: e.isActive("callout"),
      table: e.isActive("table"),
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  });

  const chain = () => editor.chain().focus();

  const history = (
    <>
      <ToolButton
        label="Undo"
        shortcut="undo"
        icon={Undo}
        disabled={!state.canUndo}
        onClick={() => chain().undo().run()}
      />
      <ToolButton
        label="Redo"
        shortcut="redo"
        icon={Redo}
        disabled={!state.canRedo}
        onClick={() => chain().redo().run()}
      />
    </>
  );

  return (
    <Toolbar
      label="Formatting"
      aria-keyshortcuts={describeShortcut("bars", mac).aria}
      data-editor-toolbar
      onKeyDown={escapeToText(editor)}
      // Nothing in it works on a post that can only be read, so it is no Tab stop either.
      {...((locked || !editor.isEditable) && { tabIndex: -1 })}
      className={cn(
        "sticky top-14 z-[5] flex items-center gap-0.5 rounded-t-lg border-b bg-background/95 p-1 backdrop-blur",
        // One row that scrolls sideways on a phone: wrapped it takes three or four, on a screen that is half keyboard.
        "overflow-x-auto overscroll-x-contain [scrollbar-width:none] *:shrink-0 md:flex-wrap md:overflow-visible",
        className,
      )}
    >
      {onPhone && (
        <>
          {history}
          {DIVIDER}
        </>
      )}
      <TextStyleMenu
        editor={editor}
        active={activeTextStyle(state)}
        onPick={(style) =>
          style.level === null ? chain().setParagraph().run() : chain().setHeading({ level: style.level }).run()
        }
      />
      <BlockActionsMenu editor={editor} />
      {DIVIDER}
      <ToolButton label="Bold" shortcut="bold" icon={Bold} active={state.bold} onClick={() => chain().toggleBold().run()} />
      <ToolButton label="Italic" shortcut="italic" icon={Italic} active={state.italic} onClick={() => chain().toggleItalic().run()} />
      <ToolButton
        label="Strikethrough"
        shortcut="strike"
        icon={Strikethrough}
        active={state.strike}
        onClick={() => chain().toggleStrike().run()}
      />
      <ToolButton
        label="Inline code"
        shortcut="code"
        icon={Code}
        active={state.code}
        onClick={() => chain().toggleCode().run()}
      />
      <ToolButton
        label="Link"
        shortcut="link"
        icon={LinkIcon}
        active={state.link}
        disabled={!state.canLink}
        onClick={onLink}
      />
      {onComment && <ToolButton label="Comment on this" shortcut="comment" icon={MessageSquarePlus} onClick={onComment} />}
      {DIVIDER}
      <ToolButton
        label="Bulleted list"
        shortcut="bulletList"
        icon={List}
        active={state.bulletList}
        onClick={() => chain().toggleBulletList().run()}
      />
      <ToolButton
        label="Numbered list"
        shortcut="orderedList"
        icon={ListOrdered}
        active={state.orderedList}
        onClick={() => chain().toggleOrderedList().run()}
      />
      <ToolButton
        label="Quote"
        shortcut="blockquote"
        icon={Quote}
        active={state.blockquote}
        onClick={() => chain().toggleBlockquote().run()}
      />
      <ToolButton
        label="Callout"
        icon={Megaphone}
        active={state.callout}
        onClick={() =>
          state.callout
            ? chain()
                .command(({ tr }) => removeCallout(tr))
                .run()
            : chain().toggleWrap("callout", { variant: "info" }).run()
        }
      />
      <ToolButton
        label="Code block"
        shortcut="codeBlock"
        icon={SquareCode}
        active={state.codeBlock}
        onClick={() => chain().toggleCodeBlock().run()}
      />
      {state.codeBlock && (
        <ToolbarItem>
          <select
            aria-label="Code language"
            value={state.language}
            onChange={(event) =>
              chain()
                .updateAttributes("codeBlock", { language: event.target.value || null })
                .run()
            }
            className="h-11 rounded-md border bg-background px-2 text-xs md:h-8"
          >
            {CODE_LANGUAGES.map((language) => (
              <option key={language} value={language}>
                {language || "Plain text"}
              </option>
            ))}
          </select>
        </ToolbarItem>
      )}
      {DIVIDER}
      <ToolButton label="Image" icon={ImagePlus} onClick={onImage} />
      <ToolButton label="Embed video" icon={Film} onClick={onEmbed} />
      <ToolButton
        label="Table"
        icon={TableIcon}
        disabled={state.table}
        onClick={() => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}
      />
      <ToolButton label="Divider" icon={Minus} onClick={() => chain().setHorizontalRule().run()} />
      <ChallengeInsertMenu
        editor={editor}
        blocks={blocks}
        onPick={(id) => insertBlock(editor, id, (dialog) => (dialog === "image" ? onImage() : onEmbed()))}
      />
      <ToolButton label="Import a Word file" icon={FileUp} onClick={onImport} />
      <span className="ml-auto" />
      {onFind && <ToolButton label="Find and replace" shortcut="find" icon={Search} onClick={onFind} />}
      {!onPhone && history}
    </Toolbar>
  );
}

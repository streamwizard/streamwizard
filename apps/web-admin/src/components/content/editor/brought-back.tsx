"use client";

import { useEffect, useEffectEvent, useRef, type Dispatch, type SetStateAction } from "react";
import type { Editor } from "@tiptap/react";
import { closeHistory } from "@tiptap/pm/history";
import { toast } from "sonner";
import { CONTENT_TYPES, type Doc } from "@repo/cms";
import { useActionTransition } from "@/hooks/use-action-transition";
import type { ContentDraft, ContentType } from "@/lib/cms/draft";
import { bringBack, type Part } from "@/lib/cms/editor/bring-back";
import { takeHandoff, type PartToBringBack } from "@/lib/cms/editor/handoff";
import type { LocalCopy } from "@/lib/cms/editor/local-copy";
import type { DraftImages } from "@/lib/cms/media/draft-images";
import { isShortcut } from "@/lib/cms/shortcuts";
import { formatLocalTime } from "@/lib/local-time";
import { isReadableDraft } from "./blocks/readable";
import { UNDO_MS } from "./blocks/undo-toast";
import { useEditorWorkspace } from "./editor-workspace";

interface BroughtBackProps {
  contentId: string;
  type: ContentType;
  draft: ContentDraft;
  setDraft: Dispatch<SetStateAction<ContentDraft>>;
  copy: LocalCopy;
  /** Saves what is unsaved, then runs `job` before the next save. Null when the save failed. */
  flushThen: <R>(job: () => Promise<R>) => Promise<R | null>;
  /** Text from this browser is offered: what the person picks comes first. */
  waiting: boolean;
  readOnly: boolean;
  addImages: (images: DraftImages) => void;
}

const LOCKED = "This post can't be edited right now, so nothing changed.";

/** Other text as one step in the editor's own history, so Ctrl+Z takes it back and typing before it stays a step. */
function replaceText(editor: Editor, doc: Doc): void {
  editor
    .chain()
    .command(({ tr }) => Boolean(closeHistory(tr)))
    .setContent(doc)
    .run();
}

const isEditable = (element: Element | null) => element?.closest("input, textarea, select, [contenteditable=true]");

/**
 * Puts the part someone picked on the compare page in the draft, as an edit
 * like any other: it is checked and saved the normal way. The draft it changes
 * is saved first and kept as a version. Shows a message with Undo; Ctrl+Z does
 * the same.
 */
export function BroughtBack({ contentId, draft, setDraft, waiting, readOnly, ...props }: BroughtBackProps) {
  const editors = useEditorWorkspace()?.editors;
  const left = useRef<PartToBringBack | null>(null);
  const [, start] = useActionTransition();
  /** The message on screen, and what its Undo does. */
  const undoing = useRef<{ toast: string | number; undo: () => void } | null>(null);

  useEffect(() => {
    left.current ??= takeHandoff(contentId, "part");
    return () => {
      if (undoing.current) toast.dismiss(undoing.current.toast);
    };
  }, [contentId]);

  /** The text editor of a section, or of the body. */
  const editorOf = (sectionId: string | null): Editor | null => {
    const index = sectionId === null ? undefined : draft.sections.findIndex((section) => section.id === sectionId);
    const found = editors?.find((one) => one.section === index)?.editor;
    return found && !found.isDestroyed ? found : null;
  };

  const apply = useEffectEvent((part: Part) => {
    props.copy.replaceNext();
    const { undo, linkTaken } = bringBack(draft, part);
    setDraft((current) => bringBack(current, part).draft);
    // An editor that is open owns its text, so it gets the other text as an edit.
    const text = part.kind === "fields" ? part.values.body : part.kind === "section" ? part.section.body : undefined;
    const editor = text && editorOf(part.kind === "section" ? part.section.id : null);
    if (text && editor) {
      replaceText(editor, text);
      // Only text changed: from here Ctrl+Z is the editor's own.
      if (part.kind === "fields") editor.commands.focus("start");
    }
    return { undo, linkTaken };
  });

  const takeBack = useEffectEvent((undo: Part) =>
    start(async () => {
      undoing.current = null;
      if (readOnly) return void toast.error(LOCKED);
      const done = await props.flushThen(async () => apply(undo));
      if (!done) toast.error("Couldn't save your last changes, so nothing was undone.");
    }),
  );

  const begin = useEffectEvent(({ part, label, versionOf, images }: PartToBringBack) =>
    start(async () => {
      if (readOnly) return void toast.error(LOCKED);
      if (!isReadableDraft(props.type, bringBack(draft, part).draft))
        return void toast.error("This part needs a newer version of the editor, so nothing was brought back.");
      props.addImages(images);
      const result = await props.flushThen(async () => apply(part));
      if (!result) return void toast.error("Couldn't save your last changes, so nothing was brought back.");
      if (result.linkTaken) toast.warning("Another section has its old link now, so this one gets a new link.");
      const undo = () => takeBack(result.undo);
      const from = versionOf ? formatLocalTime(versionOf, "monthDay") : "the site";
      const id = toast.success(`${label} brought back from ${from}.`, {
        duration: UNDO_MS,
        classNames: { actionButton: "max-md:h-11! max-md:px-4!" },
        action: { label: "Undo", onClick: undo },
        onDismiss: () => (undoing.current = null),
        onAutoClose: () => (undoing.current = null),
      });
      undoing.current = { toast: id, undo };
    }),
  );

  // Each text on the page has an editor of its own, and they arrive one by one.
  const texts = CONTENT_TYPES[props.type].hasSections ? draft.sections.length + 1 : 1;
  const ready = !waiting && (readOnly || (editors?.length ?? 0) >= texts);
  useEffect(() => {
    const part = left.current;
    if (!ready || !part) return;
    left.current = null;
    begin(part);
  }, [ready]);

  // Ctrl+Z in a text field or a text editor is about what was typed there.
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (!isShortcut(event, "undo")) return;
    const last = undoing.current;
    if (!last || isEditable(document.activeElement)) return;
    event.preventDefault();
    toast.dismiss(last.toast);
    last.undo();
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);

  return null;
}

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import type { MutableRefObject } from "react";
import type { Widget } from "@/types/widgets";
import { publishWidgetToLibrary } from "@/actions/widgets/widget-library";
import { parseWidgetFields } from "@/components/widgets/editor/widget-editor-fields";
import { useActionTransition } from "@/hooks/use-action-transition";
import { useUnsavedChangesGuard } from "@/hooks/use-unsaved-changes-guard";
import { saveWidgetDraft, storedWidget } from "@/hooks/widgets/save-widget-draft";
import { safeNextPath } from "@repo/supabase/auth/safe-next-path";

/**
 * The four editable sources. They live in refs, not state: Monaco owns the text
 * and re-rendering the editor on every keystroke would fight it. Anything that
 * needs to *react* to a change (the preview, the demo panel) is mirrored into
 * state deliberately, at the point it matters.
 *
 * Created and written by `useWidgetPreview` — the hot-reload path is the only
 * writer. Everyone else, this hook included, only reads them.
 */
export interface WidgetSources {
  html: MutableRefObject<string>;
  js: MutableRefObject<string>;
  css: MutableRefObject<string>;
  fieldsJson: MutableRefObject<string>;
}

/**
 * The saveable document: sources, metadata, dirty tracking, and the two writes
 * (save, publish-to-library) plus the leave-guards that protect them.
 */
export function useWidgetDraft(
  widget: Widget,
  { sources, onSaved }: { sources: WidgetSources; onSaved: () => void },
) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const fromUrl = searchParams.get("from");

  const [name, setName] = useState(widget.name);
  // Widget metadata, saved with the code instead of only reaching the library
  // submission -- the widget row's own description and tags used to rot.
  const [description, setDescription] = useState(widget.description ?? "");
  const [tagsText, setTagsText] = useState(widget.tags?.join(", ") ?? "");
  const [isDirty, setIsDirty] = useState(false);
  // Goes up with every edit, so a save can tell whether more came after it.
  const revision = useRef(0);
  const [stored] = useState(() => storedWidget(widget));
  const { requestLeave, dialogProps: unsavedDialogProps } =
    useUnsavedChangesGuard(isDirty);
  const [isSaving, startSave] = useActionTransition();
  const [isPublishing, startPublish] = useActionTransition();

  function markDirty() {
    revision.current += 1;
    setIsDirty(true);
  }

  function parsedTags(): string[] {
    return tagsText
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
  }

  const handleSave = useCallback(() => {
    const { fields, problem } = parseWidgetFields(sources.fieldsJson.current);
    if (!fields) {
      toast.error("Fix the Fields tab before saving", { description: problem });
      return;
    }
    startSave(async () => {
      const outcome = await saveWidgetDraft(
        stored,
        {
          name,
          description,
          tags: parsedTags(),
          html: sources.html.current,
          js: sources.js.current,
          extra_css: sources.css.current,
          fields,
        },
        revision,
      );
      if (outcome === "failed") return;
      if (outcome === "saved") setIsDirty(false);
      onSaved();
      toast.success("Widget saved");
    });
    // handleSave is bound into a Monaco command once at mount; the refs it reads
    // are stable, and the state it reads is re-read via the latest closure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, description, tagsText, stored, onSaved]);

  // Keep the Monaco keybinding pointed at the current closure without
  // re-registering the command on every keystroke.
  const handleSaveRef = useRef(handleSave);
  useEffect(() => {
    handleSaveRef.current = handleSave;
  }, [handleSave]);

  function publish(title: string, onDone: () => void) {
    startPublish(async () => {
      const { error } = await publishWidgetToLibrary(widget.id, {
        title,
        description,
        tags: parsedTags(),
      });
      if (error) {
        toast.error(error);
        return;
      }
      onDone();
      toast.success("Submitted for review");
    });
  }

  function handleBack() {
    requestLeave(() => {
      const backTo = safeNextPath(fromUrl);
      if (backTo) {
        router.push(backTo);
        return;
      }
      router.back();
    });
  }

  return {
    name,
    setName,
    description,
    setDescription,
    tagsText,
    setTagsText,
    isDirty,
    markDirty,
    isSaving,
    isPublishing,
    handleSave,
    handleSaveRef,
    publish,
    handleBack,
    unsavedDialogProps,
  };
}

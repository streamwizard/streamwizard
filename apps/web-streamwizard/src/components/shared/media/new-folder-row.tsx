"use client";

import { useId, useRef, useState } from "react";
import { Folder } from "lucide-react";
import { Input, Spinner } from "@repo/ui";
import { useActionTransition } from "@/hooks/use-action-transition";

interface NewFolderRowProps {
  /** Answers with the sentence to show under the field, or null when it worked. */
  onSave: (name: string) => Promise<string | null>;
  /** `byKeyboard`: the field had the focus, so something else should get it. */
  onClose: (byKeyboard: boolean) => void;
}

/** A folder that still needs its name, right where it will be. Enter or leaving the field makes it, Escape doesn't. */
export function NewFolderRow({ onSave, onClose }: NewFolderRowProps) {
  const id = useId();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useActionTransition();
  // Enter closes the field, which counts as leaving it too.
  const busy = useRef(false);

  const close = (byKeyboard: boolean) => {
    busy.current = true;
    onClose(byKeyboard);
  };

  const save = (byKeyboard: boolean) => {
    if (busy.current) return;
    // Leaving it empty, or with a name that was just refused, is giving up.
    if (!name.trim() || (error && !byKeyboard)) return close(byKeyboard);
    busy.current = true;
    startSaving(async () => {
      const problem = await onSave(name);
      busy.current = false;
      if (problem) setError(problem);
      else close(byKeyboard);
    });
  };

  return (
    <li className="py-0.5 pl-7">
      <div className="flex items-center gap-2">
        {saving ? <Spinner aria-hidden className="size-4 shrink-0" /> : <Folder aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
        <Input
          autoFocus
          // In a window, Escape is for this field first.
          data-own-escape
          value={name}
          readOnly={saving}
          autoComplete="off"
          placeholder="Folder name"
          aria-label="Name of the new folder"
          aria-invalid={error !== null}
          aria-describedby={error ? id : undefined}
          className="h-8"
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") save(true);
            if (event.key === "Escape" && !busy.current) close(true);
          }}
          onBlur={() => save(false)}
        />
      </div>
      {error && (
        <p id={id} role="alert" className="pt-1 pl-6 text-xs text-destructive">
          {error}
        </p>
      )}
    </li>
  );
}

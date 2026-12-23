"use client";

import { useRef, useState } from "react";
import { Input } from "@repo/ui";
import { MAX_LABEL_LENGTH } from "@/components/overlays/editor/overlay-item-helpers";

interface LabelFieldProps {
  label: string;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onFocus: () => void;
  onChange: (label: string) => void;
}

/**
 * A widget's label. The field can be emptied to type a new one, but a widget
 * without a label can't be saved, so an empty field puts back the label from
 * before the edit until there is something to replace it with.
 */
export function LabelField({ label, inputRef, onFocus, onChange }: LabelFieldProps) {
  const [isEmpty, setIsEmpty] = useState(false);
  const labelBeforeEdit = useRef(label);

  return (
    <Input
      ref={inputRef}
      value={isEmpty ? "" : label}
      maxLength={MAX_LABEL_LENGTH}
      onFocus={() => {
        labelBeforeEdit.current = label;
        onFocus();
      }}
      onChange={(e) => {
        const next = e.target.value;
        const nextIsEmpty = next.trim() === "";
        setIsEmpty(nextIsEmpty);
        onChange(nextIsEmpty ? labelBeforeEdit.current : next);
      }}
      onBlur={() => setIsEmpty(false)}
      className="h-8 text-sm"
    />
  );
}

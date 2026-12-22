"use client";

import { useId } from "react";
import { Checkbox, Label, Textarea } from "@repo/ui";
import { MAX_ALT_LENGTH } from "@/lib/cms/media/media";
import { FormField } from "../form-field";

export interface AltValue {
  alt: string;
  decorative: boolean;
}

interface AltFieldsProps {
  value: AltValue;
  onChange: (value: AltValue) => void;
  label?: string;
  autoFocus?: boolean;
}

/** The alt text of an image, or the mark that it needs none. */
export function AltFields({ value, onChange, label = "Alt text", autoFocus }: AltFieldsProps) {
  const uid = useId();
  return (
    <>
      <FormField label={label} htmlFor={`${uid}-alt`}>
        <Textarea
          id={`${uid}-alt`}
          value={value.decorative ? "" : value.alt}
          maxLength={MAX_ALT_LENGTH}
          disabled={value.decorative}
          autoFocus={autoFocus}
          onChange={(event) => onChange({ ...value, alt: event.target.value })}
        />
      </FormField>
      <div className="flex items-center gap-2">
        <Checkbox
          id={`${uid}-decorative`}
          checked={value.decorative}
          onCheckedChange={(checked) => onChange({ ...value, decorative: checked === true })}
        />
        <Label htmlFor={`${uid}-decorative`}>Decorative (screen readers skip it)</Label>
      </div>
    </>
  );
}

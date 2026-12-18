"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Copy, Eye, EyeOff } from "lucide-react";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@repo/ui";

/** Copies `value`; `what` is the sentence-case name for the toast ("Stream key"). */
export async function copyText(value: string, what: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(`${what} copied`);
  } catch {
    toast.error(`Couldn't copy the ${what.toLowerCase()}. Select it and copy it by hand.`);
  }
}

/** A value to paste into another app, in Geist Mono, with a copy button. */
export function CopyField({
  id,
  what,
  value,
  describedBy,
}: {
  id: string;
  what: string;
  value: string;
  describedBy?: string;
}) {
  return (
    <InputGroup>
      <InputGroupInput id={id} readOnly value={value} className="font-mono text-sm" aria-describedby={describedBy} />
      <InputGroupAddon align="inline-end">
        <InputGroupButton
          size="icon-xs"
          aria-label={`Copy ${what.toLowerCase()}`}
          onClick={() => copyText(value, what)}
        >
          <Copy />
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}

/**
 * A secret (stream key, SRT passphrase): masked until the streamer shows it.
 * Editable only when `onChange` is given.
 */
export function SecretField({
  id,
  what,
  value,
  onChange,
  invalid,
  describedBy,
  disabled,
  placeholder,
}: {
  id: string;
  what: string;
  value: string;
  onChange?: (value: string) => void;
  invalid?: boolean;
  describedBy?: string;
  disabled?: boolean;
  placeholder?: string;
}) {
  const [shown, setShown] = useState(false);
  const name = what.toLowerCase();
  return (
    <InputGroup>
      <InputGroupInput
        id={id}
        type={shown ? "text" : "password"}
        value={value}
        readOnly={!onChange}
        onChange={onChange && ((e) => onChange(e.target.value))}
        disabled={disabled}
        placeholder={placeholder}
        // A secret for another app, not a login: keep password managers out.
        autoComplete="off"
        data-1p-ignore
        data-lpignore="true"
        data-bwignore
        spellCheck={false}
        className="font-mono text-sm placeholder:font-sans"
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
      />
      <InputGroupAddon align="inline-end">
        <InputGroupButton
          size="icon-xs"
          aria-label={shown ? `Hide ${name}` : `Show ${name}`}
          aria-pressed={shown}
          onClick={() => setShown((s) => !s)}
        >
          {shown ? <EyeOff /> : <Eye />}
        </InputGroupButton>
        <InputGroupButton
          size="icon-xs"
          aria-label={`Copy ${name}`}
          disabled={!value}
          onClick={() => copyText(value, what)}
        >
          <Copy />
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}

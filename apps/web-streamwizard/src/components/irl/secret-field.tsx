"use client";

import { useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Copy, Eye, EyeOff } from "lucide-react";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@repo/ui";

/** Copies `value`; `what` is the sentence-case name for the toast ("Stream key"). */
export async function copyText(value: string, what: string, masked = false) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(`${what} copied`);
  } catch {
    const how = masked ? "Show it, then select and copy it." : "Select it and copy it by hand.";
    toast.error(`Couldn't copy the ${what.toLowerCase()}. ${how}`);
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

const noSubscribe = () => () => {};

/**
 * A secret (stream key, SRT passphrase): masked until the streamer shows it.
 * Editable only when `onChange` is given and `readOnly` is not set.
 */
export function SecretField({
  id,
  what,
  value,
  onChange,
  invalid,
  describedBy,
  disabled,
  readOnly,
  copyDisabled,
  placeholder,
}: {
  id: string;
  what: string;
  value: string;
  onChange?: (value: string) => void;
  invalid?: boolean;
  describedBy?: string;
  disabled?: boolean;
  readOnly?: boolean;
  copyDisabled?: boolean;
  placeholder?: string;
}) {
  const [shown, setShown] = useState(false);
  // Chrome offers saved logins in any editable type="password" field, whatever
  // autocomplete says, so an editable secret is type="text" masked by CSS.
  // Browsers without -webkit-text-security fall back to type="password".
  const cssMask = useSyncExternalStore(
    noSubscribe,
    () => CSS.supports("-webkit-text-security", "disc"),
    () => true,
  );
  const editable = !!onChange;
  const name = what.toLowerCase();
  const type = shown || (editable && cssMask) ? "text" : "password";
  return (
    <InputGroup>
      <InputGroupInput
        id={id}
        type={type}
        value={value}
        readOnly={!editable || readOnly}
        onChange={onChange && ((e) => onChange(e.target.value))}
        disabled={disabled}
        placeholder={placeholder}
        // A secret for another app, not a login: keep password managers out.
        autoComplete="off"
        data-1p-ignore
        data-lpignore="true"
        data-bwignore
        spellCheck={false}
        className={`font-mono text-sm placeholder:font-sans ${type === "text" && !shown ? "[-webkit-text-security:disc]" : ""}`}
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
          disabled={!value || copyDisabled}
          onClick={() => copyText(value, what, !shown)}
        >
          <Copy />
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}

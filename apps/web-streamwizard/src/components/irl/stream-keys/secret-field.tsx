"use client";

import { useState, useSyncExternalStore } from "react";
import { Copy, Eye, EyeOff } from "lucide-react";
import { cn, IconButton, InputGroup, InputGroupAddon, InputGroupInput } from "@repo/ui";
import { copyText } from "@/lib/irl/copy-text";

const noSubscribe = () => () => {};

interface SecretFieldProps {
  id: string;
  /** Its name at the start of a sentence: "Stream key". */
  what: string;
  value: string;
  /** Without it the field can only be shown and copied. */
  onChange?: (value: string) => void;
  invalid?: boolean;
  describedBy?: string;
  disabled?: boolean;
  readOnly?: boolean;
  copyDisabled?: boolean;
  placeholder?: string;
}

/** A secret for another app (stream key, SRT passphrase), masked until its owner shows it. */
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
}: SecretFieldProps) {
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
    <InputGroup className="border-border bg-card h-11 md:h-9 dark:border-input">
      <InputGroupInput
        id={id}
        type={type}
        value={value}
        readOnly={!editable || readOnly}
        onChange={onChange && ((event) => onChange(event.target.value))}
        disabled={disabled}
        placeholder={placeholder}
        // Not a login: keep password managers out.
        autoComplete="off"
        data-1p-ignore
        data-lpignore="true"
        data-bwignore
        autoCapitalize="none"
        spellCheck={false}
        className={cn(
          "font-mono text-sm placeholder:font-sans",
          type === "text" && !shown && "[-webkit-text-security:disc]",
        )}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
      />
      <InputGroupAddon align="inline-end" className="gap-0">
        <IconButton label={shown ? `Hide ${name}` : `Show ${name}`} variant="ghost" onClick={() => setShown((on) => !on)}>
          {shown ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
        </IconButton>
        <IconButton
          label={`Copy ${name}`}
          variant="ghost"
          disabled={!value || copyDisabled}
          onClick={() => void copyText(value, what, !shown)}
        >
          <Copy aria-hidden />
        </IconButton>
      </InputGroupAddon>
    </InputGroup>
  );
}

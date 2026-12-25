"use client";

import { type ReactNode, Suspense } from "react";
import type { PickerOption } from "@repo/ui/components/discord/options";
import { Picker } from "@repo/ui/components/discord/pickers";
import type { ServerOptions } from "@/lib/discord/picker-options";
import { useServerOptions } from "./server-options";

export interface ListPickerProps {
  id?: string;
  value: string | null;
  onChange(value: string | null): void;
  placeholder?: string;
  disabled?: boolean;
}

interface ListPickerTexts {
  /** "channel" or "role", and several of them. */
  what: string;
  many: string;
  /** Under a saved one that isn't in Discord's list. */
  missing: string;
  /** In the list when a search finds nothing. */
  empty: string;
}

interface ListPickerInput extends ListPickerProps, ListPickerTexts {
  /** Options that aren't in Discord's lists, so they have their name without Discord too. */
  always?: PickerOption[];
  /** The options to show, out of everything the server has. With the ones of `always`, in their place. */
  pick(options: Extract<ServerOptions, { status: "ready" }>): PickerOption[];
}

export function PickerNote({ wrong = false, children }: { wrong?: boolean; children: ReactNode }) {
  return (
    <p role="status" className={wrong ? "text-xs text-amber-700 dark:text-amber-400" : "text-muted-foreground text-xs"} data-record="true">
      {children}
    </p>
  );
}

/** While the lists aren't there: what is saved stays, and can't be changed by accident. */
function WithoutList({ id, value, what, always = [], children }: Pick<ListPickerInput, "id" | "value" | "what" | "always"> & { children: ReactNode }) {
  const options = value && !always.some((option) => option.value === value) ? [{ value, label: `Your saved ${what}` }] : always;
  return (
    <div className="w-full min-w-0 space-y-1.5">
      <Picker id={id} value={value} options={options} onChange={() => {}} placeholder={`No ${what} yet`} disabled />
      {children}
    </div>
  );
}

function WithList({ pick, missing, empty, what, always, id, value, onChange, placeholder, disabled }: ListPickerInput) {
  const answer = useServerOptions();
  if (answer.status === "unread") {
    return (
      <WithoutList id={id} value={value} what={what} always={always}>
        <PickerNote>{answer.text}</PickerNote>
      </WithoutList>
    );
  }
  const options = pick(answer);
  const isMissing = value !== null && !options.some((option) => option.value === value);
  return (
    <div className="w-full min-w-0 space-y-1.5">
      <Picker
        id={id}
        value={value}
        onChange={onChange}
        placeholder={placeholder}
        disabled={disabled}
        options={options}
        // The sentence under it says the rest. The bot sees every role, so one that is missing is gone.
        missingText={what === "role" ? "Deleted role" : `Hidden or deleted ${what}`}
        emptyText={empty}
      />
      {isMissing && <PickerNote wrong>{missing}</PickerNote>}
    </div>
  );
}

/** One channel or role of the server, also while Discord is slow, doesn't answer, or no longer has the saved one. */
export function ListPicker(props: ListPickerInput) {
  return (
    <Suspense
      fallback={
        <WithoutList {...props}>
          <PickerNote>{`Asking Discord for your ${props.many}…`}</PickerNote>
        </WithoutList>
      }
    >
      <WithList {...props} />
    </Suspense>
  );
}

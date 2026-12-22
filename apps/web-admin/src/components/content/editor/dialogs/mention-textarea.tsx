"use client";

import { useId, useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent } from "react";
import useSWR from "swr";
import { Textarea } from "@repo/ui";
import { listMentionableAdminsAction } from "@/actions/cms/people";
import { PersonName } from "@/components/content/person-name";
import { matchAdmins, mentionQuery } from "@/lib/cms/mentions";
import { cn } from "@/lib/utils";
import type { CmsMentionOption } from "@/types/cms";

interface MentionTextareaProps extends Omit<ComponentProps<typeof Textarea>, "value" | "onChange"> {
  value: string;
  onValueChange: (value: string) => void;
}

/** Said before they're picked: these can be named, but nothing reaches them. */
const PROBLEMS: Record<NonNullable<CmsMentionOption["problem"]>, string> = {
  "no-discord": "No Discord linked, won't be notified",
  "shared-name": "Two admins have this name, won't be notified",
};

async function loadAdmins(): Promise<CmsMentionOption[]> {
  const { error, admins } = await listMentionableAdminsAction();
  if (error) throw new Error(error);
  return admins;
}

/** A text box where "@" opens the list of admins. While it's open the box has aria-controls. */
export function MentionTextarea({ value, onValueChange, ...props }: MentionTextareaProps) {
  const listId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  /** Where the caret goes once the picked name is in the box. */
  const nextCaret = useRef<number | null>(null);
  const [caret, setCaret] = useState<number | null>(null);
  /** The "@" whose list was closed with Escape. */
  const [closed, setClosed] = useState<number | null>(null);
  const [index, setIndex] = useState(0);

  const typed = caret === null ? null : mentionQuery(value, caret);
  // A name can also be typed out in full, so without the list nothing is lost.
  const { data: admins = [] } = useSWR(typed ? "cms-mentionable-admins" : null, loadAdmins, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  const matches = typed && typed.start !== closed ? matchAdmins(admins, typed.query) : [];
  const open = matches.length > 0;
  const active = Math.min(index, matches.length - 1);
  const optionId = (admin: CmsMentionOption) => `${listId}-${admin.id}`;

  useLayoutEffect(() => {
    if (nextCaret.current === null) return;
    field.current?.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = null;
  }, [value]);

  const pick = (admin: CmsMentionOption) => {
    if (!typed || caret === null) return;
    const before = `${value.slice(0, typed.start)}@${admin.name} `;
    nextCaret.current = before.length;
    setCaret(before.length);
    onValueChange(before + value.slice(caret).replace(/^ /, ""));
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!open || event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") setIndex((active + 1) % matches.length);
    else if (event.key === "ArrowUp") setIndex((active - 1 + matches.length) % matches.length);
    else if (event.key === "Enter" || event.key === "Tab") pick(matches[active]!);
    else if (event.key === "Escape") setClosed(typed!.start);
    else return;
    event.preventDefault();
  };

  return (
    <div className="relative">
      <Textarea
        {...props}
        ref={field}
        value={value}
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? optionId(matches[active]!) : undefined}
        onChange={(event) => {
          setCaret(event.target.selectionStart);
          setIndex(0);
          if (!mentionQuery(event.target.value, event.target.selectionStart)) setClosed(null);
          onValueChange(event.target.value);
        }}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        onBlur={() => setCaret(null)}
        onKeyDown={onKeyDown}
      />
      {open && (
        <div
          id={listId}
          role="listbox"
          aria-label="Admins"
          className="absolute inset-x-0 top-full z-10 mt-1 rounded-lg border bg-popover p-1 shadow-md"
        >
          {matches.map((admin, position) => (
            <button
              key={admin.id}
              id={optionId(admin)}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={position === active}
              // The caret stays in the box: the click must not take focus.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(admin)}
              className={cn(
                "flex min-h-11 w-full flex-wrap items-center gap-x-2 rounded-md px-2 py-1 text-left text-sm md:min-h-9",
                position === active && "bg-muted",
              )}
            >
              <PersonName person={admin} />
              {admin.problem && <span className="text-xs text-muted-foreground">{PROBLEMS[admin.problem]}</span>}
            </button>
          ))}
        </div>
      )}
      {/* Always there: a screen reader only reads out what changes in it. */}
      <p role="status" className="sr-only">
        {open ? `${matches.length} ${matches.length === 1 ? "admin" : "admins"} to mention` : ""}
      </p>
    </div>
  );
}

"use client";

import { Button, InputGroup, InputGroupAddon, InputGroupInput } from "@repo/ui";
import { X } from "lucide-react";
import { useRef, useState } from "react";
import { addAlias, type CommandDraft } from "@/lib/commands/draft";
import { FieldError } from "./field-error";

type AliasesInputProps = { id: string; draft: CommandDraft; error: string | undefined; onUpdate(change: (now: CommandDraft) => CommandDraft): void };

/** More names for the same command: added one by one, in a list below the box. */
export function AliasesInput({ id, draft, error, onUpdate }: AliasesInputProps) {
  const box = useRef<HTMLInputElement>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const problem = refused ?? error;

  const add = () => {
    const { draft: next, error } = addAlias(draft);
    setRefused(error);
    if (next) onUpdate(() => next);
    // Ready for the next one.
    box.current?.focus();
  };

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <InputGroup className="h-11 md:h-9">
          <InputGroupAddon aria-hidden>!</InputGroupAddon>
          <InputGroupInput
            ref={box}
            id={id}
            value={draft.newAlias}
            placeholder="links"
            autoComplete="off"
            autoCapitalize="none"
            aria-invalid={Boolean(problem)}
            aria-describedby={problem ? `${id}-error` : undefined}
            onChange={(e) => {
              const newAlias = e.target.value.replace(/^[!/]+/, "");
              setRefused(null);
              onUpdate((now) => ({ ...now, newAlias }));
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || !draft.newAlias.trim()) return;
              // Enter would save the whole command.
              e.preventDefault();
              add();
            }}
          />
        </InputGroup>
        <Button type="button" variant="outline" className="h-11 md:h-9" disabled={!draft.newAlias.trim()} onClick={add}>
          Add
        </Button>
      </div>
      <FieldError id={`${id}-error`}>{problem}</FieldError>
      {draft.aliases.length > 0 && (
        <ul aria-label="Aliases" className="divide-y rounded-md border">
          {draft.aliases.map((alias) => (
            <li key={alias} className="flex min-h-11 items-center justify-between gap-2 pl-3 text-sm md:min-h-9">
              <span className="min-w-0 truncate">!{alias}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="text-muted-foreground size-11 shrink-0 md:size-9"
                aria-label={`Remove !${alias}`}
                onClick={() => {
                  setRefused(null);
                  onUpdate((now) => ({ ...now, aliases: now.aliases.filter((name) => name !== alias) }));
                  box.current?.focus();
                }}
              >
                <X aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

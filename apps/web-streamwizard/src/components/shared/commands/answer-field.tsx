"use client";

import { Label } from "@repo/ui";
import { needsLink } from "@repo/commands/schema";
import type { KnownValues } from "@repo/workflows/definition/saved-values";
import { Link2 } from "lucide-react";
import { useMemo } from "react";
import { offeredValues } from "@/lib/commands/describe";
import type { CommandDraft } from "@/lib/commands/draft";
import { ChatText } from "./chat-text";
import { FieldError } from "./field-error";

type AnswerFieldProps = {
  id: string;
  draft: CommandDraft;
  values: KnownValues;
  /** It works in Discord too, where not everyone connected Twitch. */
  warnAboutLink: boolean;
  error: string | undefined;
  onChange(answer: string): void;
};

/** What the bot says, with values in it. */
export function AnswerField({ id, draft, values, warnAboutLink, error, onChange }: AnswerFieldProps) {
  const offered = useMemo(() => offeredValues(draft.builtin, values), [draft.builtin, values]);
  return (
    <div className="space-y-1.5">
      <Label id={`${id}-label`} htmlFor={id}>
        Answer
      </Label>
      <ChatText id={id} value={draft.answer} placeholder="What the bot says" offered={offered} onChange={onChange} />
      <FieldError>{error}</FieldError>
      {warnAboutLink && needsLink(draft) && (
        <p className="flex gap-2 text-sm">
          <Link2 className="text-muted-foreground mt-0.5 size-4 shrink-0" aria-hidden />
          In Discord this works for people who connected Twitch, because you use a saved value of each viewer. Others get a button to connect.
        </p>
      )}
    </div>
  );
}

"use client";

import { Label } from "@repo/ui";
import { needsLinkFor } from "@repo/commands/schema";
import type { KnownValues } from "@repo/workflows/definition/saved-values";
import { Link2 } from "lucide-react";
import { useCallback, useMemo } from "react";
import { TextWithValues } from "@/components/shared/fields/text-with-values";
import { rankValues } from "@/components/shared/fields/value-mention";
import { offeredValues } from "@/lib/commands/describe";
import type { CommandDraft } from "@/lib/commands/draft";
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
  const labels = useMemo(() => new Map(offered.map(({ path, label }) => [path, label])), [offered]);
  const matchesFor = useCallback(
    (query: string) => {
      const best = rankValues(offered, query);
      // Grouped, with the group of the best match first.
      const sources = [...new Set(best.map(({ source }) => source))];
      return sources.flatMap((source) => best.filter((value) => value.source === source).map(({ path, label }) => ({ value: path, label, group: source })));
    },
    [offered],
  );
  const reasons = warnAboutLink ? needsLinkFor(draft) : [];
  return (
    <div className="space-y-1.5">
      <Label id={`${id}-label`} htmlFor={id}>
        {draft.startsWorkflow ? (
          <span>
            The bot also says <span className="text-muted-foreground font-normal">(you can skip this)</span>
          </span>
        ) : (
          "Answer"
        )}
      </Label>
      <TextWithValues id={id} value={draft.answer} placeholder={draft.startsWorkflow ? "Like: Here we go!" : "What the bot says"} labels={labels} matchesFor={matchesFor} onChange={onChange} />
      <FieldError>{error}</FieldError>
      {reasons.length > 0 && (
        <p className="flex gap-2 text-sm">
          <Link2 className="text-muted-foreground mt-0.5 size-4 shrink-0" aria-hidden />
          In Discord this works for people who connected Twitch, because you use {reasons.map((reason) => reason.charAt(0).toLowerCase() + reason.slice(1)).join(" and ")}. Others get a button to connect.
        </p>
      )}
    </div>
  );
}

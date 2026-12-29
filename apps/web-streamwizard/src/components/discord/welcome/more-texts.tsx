"use client";

import { type ComponentProps, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { type BuiltMessage, DISCORD_LIMITS, type MessageIssue, type VariableDefinition } from "@repo/discord-message";
import { findTextBlock, MAX_MORE_TEXTS, withText } from "@repo/discord-message/welcome";
import { Button } from "@repo/ui";
import { DesignPreview } from "@/components/discord/messages/design-builder";
import { ProblemList } from "@/components/discord/parts/problem-list";
import { VariableText } from "@/components/discord/parts/variable-text";
import { pingsNewMember } from "@/lib/discord/welcome/message";

interface MoreTextsProps {
  message: BuiltMessage;
  /** The texts besides the one in the message. */
  texts: readonly string[];
  onChange(texts: string[]): void;
  variables: VariableDefinition[];
  pictures: ComponentProps<typeof DesignPreview>["pictures"];
  problemsOf(message: BuiltMessage): MessageIssue[];
  /** Whether their name in a text pings them. */
  pings: boolean;
  disabled: boolean;
}

/** More texts for the same message. The bot picks one each time, and the rest of the message stays. */
export function MoreTexts({ message, texts, onChange, variables, pictures, problemsOf, pings, disabled }: MoreTextsProps) {
  /** The one that is shown in the message: the last one somebody worked on. */
  const [shown, setShown] = useState<number | null>(null);
  const hasPlace = findTextBlock(message) !== undefined;
  const known = new Set(texts.length > 0 ? problemsOf(message).map((issue) => issue.message) : []);

  function add() {
    onChange([...texts, ""]);
    setShown(texts.length);
  }

  return (
    <section aria-labelledby="more-texts" className="-mx-4 space-y-4 border-t px-4 pt-4">
      <div className="space-y-1">
        <h2 id="more-texts" className="text-sm font-medium">
          More texts
        </h2>
        <p className="text-muted-foreground text-sm">
          {hasPlace
            ? "The bot picks one of your texts each time, never the same one twice in a row. Only the text in the first text block changes."
            : `Add a text block to your message first.${texts.length > 0 ? " Until then the bot doesn't use these texts." : " That's where another text goes."}`}
        </p>
      </div>
      {texts.map((text, index) => {
        const withThis = withText(message, text);
        // What is wrong with the message itself stands at the message.
        const problems = text.trim() && hasPlace ? problemsOf(withThis).map((issue) => issue.message).filter((problem) => !known.has(problem)) : [];
        const pinged = pingsNewMember(withThis);
        return (
          <div key={index} className="space-y-3 rounded-lg border p-3" onFocus={() => setShown(index)}>
            <div className="relative">
              <VariableText
                id={`more-text-${index}`}
                label={`Text ${index + 2}`}
                value={text}
                onChange={(next) => onChange(texts.map((old, i) => (i === index ? next : old)))}
                variables={variables}
                max={DISCORD_LIMITS.embedDescription}
                disabled={disabled}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="absolute -top-2 right-0 size-9 md:size-7"
                aria-label={`Delete text ${index + 2}`}
                disabled={disabled}
                onClick={() => {
                  onChange(texts.filter((_, i) => i !== index));
                  setShown(null);
                }}
              >
                <Trash2 />
              </Button>
            </div>
            <ProblemList problems={[...new Set(problems)]} />
            {pings && hasPlace && pinged !== pingsNewMember(message) && (
              <p className="text-muted-foreground text-sm">{pinged ? "With this text they get a ping." : "With this text they don't get a ping, because their name isn't in it."}</p>
            )}
            {shown === index && hasPlace && <DesignPreview className="rounded-lg" message={withThis} variables={variables} pictures={pictures} />}
          </div>
        );
      })}
      {texts.length < MAX_MORE_TEXTS && (
        <Button type="button" variant="outline" disabled={disabled || !hasPlace} onClick={add}>
          <Plus />
          Add another text
        </Button>
      )}
    </section>
  );
}

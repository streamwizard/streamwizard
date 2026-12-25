"use client";

import { DISCORD } from "@repo/ui/message-builder";
import { MessageText } from "@/components/discord/parts/components-preview";
import { VariableText } from "@/components/discord/parts/variable-text";
import { type BotTextVariables, withSamples } from "@/lib/discord/tickets/texts";

interface BotTextProps {
  id: string;
  label: string;
  value: string;
  onChange(value: string): void;
  variables: BotTextVariables;
  /** What the settings next to it make of a placeholder, for the example. */
  chosen?: Record<string, string>;
  /** In characters. */
  max: number;
  hint?: string;
  /** Said under the example: when the bot posts something else than that. */
  note?: string;
  placeholder?: string;
  disabled: boolean;
}

/** A text the bot posts, with an example of it underneath. */
export function BotText({ variables, chosen, note, ...text }: BotTextProps) {
  return (
    <div className="space-y-2">
      <VariableText {...text} variables={variables.offered} />
      {text.value.trim() !== "" && (
        <figure className="space-y-1">
          <figcaption className="text-muted-foreground text-xs">In Discord it reads like this</figcaption>
          <div className="rounded-md px-3 py-2 text-sm" style={{ backgroundColor: DISCORD.chat, color: DISCORD.text, fontFamily: DISCORD.font }}>
            <MessageText text={withSamples(text.value, variables.known, chosen)} />
          </div>
          {note && <p className="text-muted-foreground text-xs">{note}</p>}
        </figure>
      )}
    </div>
  );
}

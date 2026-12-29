"use client";

import { discordEmojiSchema } from "@repo/schemas/discord-emoji";
import { Button, Input } from "@repo/ui";
import { EmojiPicker } from "@repo/ui/components/message-builder/emoji-picker";
import { DISCORD_POLL_LIMITS, type DiscordPollAnswer } from "@repo/workflows/catalog/discord-polls";
import { Plus, X } from "lucide-react";
import { readAnswers } from "./discord-answers-value";

interface DiscordAnswersFieldProps {
  id: string;
  value: unknown;
  /** How many answers it needs and allows (FieldDef min/max). */
  min: number;
  max: number;
  onChange(value: DiscordPollAnswer[]): void;
}

/** The answers of a Discord poll: an emoji and a text each, in the order people see them. */
export function DiscordAnswersField({ id, value, min, max, onChange }: DiscordAnswersFieldProps) {
  const answers = readAnswers(value, min);
  const set = (index: number, patch: Partial<DiscordPollAnswer>) => onChange(answers.map((answer, i) => (i === index ? { ...answer, ...patch } : answer)));

  return (
    <div className="space-y-2">
      {answers.map((answer, index) => {
        const nth = index + 1;
        const badEmoji = !discordEmojiSchema.safeParse(answer.emoji).success;
        return (
          // Answers have no stable id; the position is the answer's identity, like in Discord's own list.
          // biome-ignore lint/suspicious/noArrayIndexKey: see above.
          <div key={index} role="group" aria-label={`Answer ${nth}`} className="space-y-1">
            <div className="flex items-center gap-1.5">
              <Input
                id={index === 0 ? id : `${id}-${index}`}
                value={answer.text}
                maxLength={DISCORD_POLL_LIMITS.answer}
                placeholder={`Answer ${nth}`}
                aria-label={`Text of answer ${nth}`}
                onChange={(e) => set(index, { text: e.target.value })}
              />
              <Input
                id={`${id}-${index}-emoji`}
                value={answer.emoji}
                maxLength={64}
                placeholder="Emoji"
                aria-label={`Emoji of answer ${nth}`}
                aria-invalid={badEmoji || undefined}
                aria-describedby={badEmoji ? `${id}-${index}-emoji-error` : undefined}
                className="w-20 shrink-0"
                onChange={(e) => set(index, { emoji: e.target.value.trim() })}
              />
              <EmojiPicker onPick={(emoji) => set(index, { emoji })} />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="shrink-0"
                disabled={answers.length <= min}
                aria-label={`Remove answer ${nth}`}
                onClick={() => onChange(answers.filter((_, i) => i !== index))}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
            {badEmoji && (
              <p id={`${id}-${index}-emoji-error`} className="text-destructive text-xs">
                Use one emoji, or leave it empty.
              </p>
            )}
          </div>
        );
      })}
      <Button type="button" variant="outline" size="sm" disabled={answers.length >= max} onClick={() => onChange([...answers, { text: "", emoji: "" }])}>
        <Plus className="h-4 w-4" /> Add an answer
      </Button>
      <p className="text-muted-foreground text-xs" data-record="true">
        {min} to {max} answers, up to {DISCORD_POLL_LIMITS.answer} characters each. An emoji is optional.
      </p>
    </div>
  );
}

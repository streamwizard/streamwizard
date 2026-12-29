"use client";

import { Label } from "@repo/ui";
import { QUEUE_LIMITS } from "@repo/schemas/viewer-queue";
import type { QueueSettings } from "@repo/supabase/queries/commands/viewer-queue";
import Link from "next/link";
import { type FormEvent, useId, useState } from "react";
import { saveQueue } from "@/actions/commands/queue";
import { TwitchChatExample } from "@/components/shared/commands/chat-example";
import { ChatText } from "@/components/shared/commands/chat-text";
import { FieldError } from "@/components/shared/commands/field-error";
import { NumberField } from "@/components/shared/fields/number-field";
import { SwitchField } from "@/components/shared/fields/switch-field";
import { FormWindow } from "@/components/shared/form-window";
import { useActionTransition } from "@/hooks/use-action-transition";
import { shownName, whoText } from "@/lib/commands/describe";
import { fromQueueDraft, offeredInTurn, type QueueDraft, queueDraft, type QueueErrors, turnExample } from "@/lib/commands/queue";
import type { CommandItem } from "@/server/commands/load";

type QueueSettingsWindowProps = {
  settings: QueueSettings;
  /** `!join`: who can join is a setting of that command. */
  join: CommandItem | undefined;
  /** Our bot is in their Discord server. */
  hasDiscord: boolean;
  onClose(): void;
};

/** How the queue works. Mounted while it is open, so it starts fresh. */
export function QueueSettingsWindow({ settings, join, hasDiscord, onClose }: QueueSettingsWindowProps) {
  const id = useId();
  const [start] = useState(() => queueDraft(settings));
  const [draft, setDraft] = useState(start);
  const [errors, setErrors] = useState<QueueErrors & { form?: string }>({});
  const [pending, startTransition] = useActionTransition();
  const joinName = join ? shownName(join.command) : "!join";
  const said = turnExample(draft.turn_text);

  const change = (patch: Partial<QueueDraft>) => {
    setDraft((now) => ({ ...now, ...patch }));
    setErrors({});
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    const { settings: typed, errors: found } = fromQueueDraft(draft);
    if (!typed) {
      setErrors(found);
      document.getElementById(`${id}-${Object.keys(found)[0]}`)?.focus();
      return;
    }
    startTransition(async () => {
      const { error } = await saveQueue(typed);
      if (error) setErrors({ form: error });
      else onClose();
    });
  };

  return (
    <FormWindow
      title="Queue settings"
      description="How people play along with you."
      isChanged={draft !== start}
      error={errors.form}
      submitLabel="Save"
      pending={pending}
      onSubmit={save}
      onClose={onClose}
      className="sm:max-w-xl"
    >
      <div className="space-y-6 md:p-6">
        <div className="grid gap-4 sm:grid-cols-2">
          <NumberField
            id={`${id}-players_per_game`}
            label="People per game"
            unit="people"
            help="So many go at once when you press Next."
            value={draft.players_per_game}
            min={1}
            max={QUEUE_LIMITS.playersPerGame}
            error={errors.players_per_game}
            onChange={(players_per_game) => change({ players_per_game })}
          />
          <NumberField
            id={`${id}-max_waiting`}
            label="Room in the queue"
            unit="people"
            help="When it's full, nobody else can join."
            value={draft.max_waiting}
            min={1}
            max={QUEUE_LIMITS.waiting}
            error={errors.max_waiting}
            onChange={(max_waiting) => change({ max_waiting })}
          />
        </div>

        <div className="space-y-3">
          <SwitchField
            id={`${id}-ask_game_name`}
            label="Ask their name in the game"
            help={`They type it after the command: ${joinName} AnnaPlays. You see it in the list.${hasDiscord ? " In Discord the bot asks for it." : ""}`}
            checked={draft.ask_game_name}
            onChange={(ask_game_name) => change({ ask_game_name })}
          />
          <SwitchField id={`${id}-new_first`} label="New people first" help="Who already played goes behind who didn't." checked={draft.new_first} onChange={(new_first) => change({ new_first })} />
          <SwitchField id={`${id}-subs_first`} label="Subscribers first" help={hasDiscord ? "They go before everybody else. In Discord that needs a connected Twitch account." : "They go before everybody else."} checked={draft.subs_first} onChange={(subs_first) => change({ subs_first })} />
          {join && (
            <p className="text-muted-foreground text-sm">
              Who can join: {whoText(join.command, false)}. You change that at {joinName} on the{" "}
              <Link href="/dashboard/commands" className="hover:text-foreground underline underline-offset-4">
                Commands
              </Link>{" "}
              tab.
            </p>
          )}
        </div>

        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label id={`${id}-turn_text-label`} htmlFor={`${id}-turn_text`}>
              When it&apos;s their turn, the bot says{hasDiscord && " in Twitch chat"}
            </Label>
            <ChatText id={`${id}-turn_text`} value={draft.turn_text} placeholder="Nothing" offered={offeredInTurn} onChange={(turn_text) => change({ turn_text })} />
            <FieldError>{errors.turn_text}</FieldError>
            {hasDiscord && <p className="text-muted-foreground text-sm">Who joined in Discord also gets a private message.</p>}
          </div>
          {said.trim() !== "" && (
            <TwitchChatExample>
              <p>
                <span className="font-medium">StreamWizard</span>: {said}
              </p>
            </TwitchChatExample>
          )}
        </div>
      </div>
    </FormWindow>
  );
}

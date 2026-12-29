"use client";

import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, IconButton, Input, InputGroup, InputGroupAddon, InputGroupInput, Label, Switch } from "@repo/ui";
import { TIMER_LIMITS } from "@repo/schemas/chat-timers";
import type { ChatTimer } from "@repo/supabase/queries/commands/chat-timers";
import { Plus, Trash2 } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { saveTimer } from "@/actions/commands/timers";
import { ExampleSection, TwitchChatExample } from "@/components/shared/commands/chat-example";
import { ChatText } from "@/components/shared/commands/chat-text";
import { FieldError } from "@/components/shared/commands/field-error";
import { useActionTransition } from "@/hooks/use-action-transition";
import type { OfferedValue } from "@/lib/commands/describe";
import { fromTimerDraft, minutesText, type TimerDraft, timerDraft, type TimerErrors, timerExample } from "@/lib/commands/timers";

/** What chat sees: the messages one after the other. */
function TimerExample({ messages, everyMinutes, highlight }: TimerDraft) {
  const minutes = Number(everyMinutes);
  const later = minutes > 0 && Number.isInteger(minutes) ? `${minutesText(minutes)} later` : "Later";
  return (
    <ExampleSection>
      <TwitchChatExample>
        {messages.map(({ key, text }, index) => {
          const said = timerExample(text) || <span className="text-muted-foreground">Your message</span>;
          return (
            <div key={key} className="space-y-2">
              {index > 0 && <p className="text-muted-foreground text-center text-xs">{later}</p>}
              {highlight ? (
                <div className="rounded-md border-l-4 border-[#9146FF] bg-[#9146FF]/10 p-2">
                  <p className="text-muted-foreground text-xs">Announcement</p>
                  <p>
                    <span className="font-medium">You</span>: {said}
                  </p>
                </div>
              ) : (
                <p>
                  <span className="font-medium">StreamWizard</span>: {said}
                </p>
              )}
            </div>
          );
        })}
      </TwitchChatExample>
    </ExampleSection>
  );
}

type NumberFieldProps = { id: string; label: string; unit: string; help: string; value: string; min: number; max: number; error: string | undefined; onChange(value: string): void };

function NumberField({ id, label, unit, help, value, min, max, error, onChange }: NumberFieldProps) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <InputGroup className="h-11 md:h-9">
        <InputGroupInput
          id={id}
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          value={value}
          aria-invalid={error !== undefined}
          aria-describedby={`${id}-help${error ? ` ${id}-error` : ""}`}
          onChange={({ target }) => onChange(target.value)}
        />
        <InputGroupAddon align="inline-end">{unit}</InputGroupAddon>
      </InputGroup>
      <p id={`${id}-help`} className="text-muted-foreground text-xs">
        {help}
      </p>
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </div>
  );
}

/** The window to make a timer, or to change one. Mounted while it is open, so it starts fresh. */
export function TimerWindow({ timer, offered, onClose }: { timer: ChatTimer | null; offered: readonly OfferedValue[]; onClose(): void }) {
  const id = useId();
  const [start] = useState(() => timerDraft(timer));
  const [draft, setDraft] = useState(start);
  const [errors, setErrors] = useState<TimerErrors & { form?: string }>({});
  const [pending, startTransition] = useActionTransition();
  const { messages } = draft;

  const update = (next: (now: TimerDraft) => TimerDraft) => {
    setDraft(next);
    setErrors({});
  };
  const change = (patch: Partial<TimerDraft>) => update((now) => ({ ...now, ...patch }));
  const setMessage = (key: number, text: string) => update((now) => ({ ...now, messages: now.messages.map((message) => (message.key === key ? { key, text } : message)) }));

  const save = (event: FormEvent) => {
    event.preventDefault();
    const { timer: typed, errors: found } = fromTimerDraft(draft);
    if (!typed) {
      setErrors(found);
      const wrong = found.name ? "name" : found.messages ? `message-${found.messages.key}` : found.every_minutes ? "every" : "chat";
      document.getElementById(`${id}-${wrong}`)?.focus();
      return;
    }
    startTransition(async () => {
      const { error } = await saveTimer({ id: timer?.id ?? null, timer: typed });
      if (error) setErrors({ form: error });
      else onClose();
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        // Only the middle scrolls, so the title and the save button stay in view.
        className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-clip p-0 sm:max-w-4xl"
        // A click beside the window doesn't throw away what was typed.
        onInteractOutside={(event) => draft !== start && event.preventDefault()}
      >
        <DialogHeader className="border-b p-4 text-left sm:px-6">
          <DialogTitle className="pr-6 leading-snug [overflow-wrap:anywhere]">{timer?.name ?? "New timer"}</DialogTitle>
          <DialogDescription>The bot says it by itself, while you&apos;re live.</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} noValidate className="flex min-h-0 flex-1 flex-col">
          <div className="relative min-h-0 flex-1 overflow-y-auto p-4 md:p-0">
            <div className="grid grid-cols-1 gap-6 md:grid-cols-[minmax(0,1fr)_19rem] md:grid-rows-[auto_1fr] md:gap-x-0">
              <div className="space-y-6 md:px-6 md:pt-6">
                <div className="space-y-1.5">
                  <Label htmlFor={`${id}-name`}>Name</Label>
                  <Input
                    id={`${id}-name`}
                    className="h-11 md:h-9"
                    value={draft.name}
                    placeholder="Discord"
                    maxLength={TIMER_LIMITS.name}
                    autoComplete="off"
                    autoFocus={!timer}
                    aria-invalid={errors.name !== undefined}
                    aria-describedby={`${id}-name-help${errors.name ? ` ${id}-name-error` : ""}`}
                    onChange={({ target }) => change({ name: target.value })}
                  />
                  <p id={`${id}-name-help`} className="text-muted-foreground text-xs">
                    Only you and your mods see this.
                  </p>
                  <FieldError id={`${id}-name-error`}>{errors.name}</FieldError>
                </div>

                <fieldset className="space-y-3">
                  <legend className="text-sm font-medium">{messages.length > 1 ? "Messages" : "Message"}</legend>
                  {messages.length > 1 && <p className="text-muted-foreground text-sm">The bot says one each time, from top to bottom.</p>}
                  {messages.map(({ key, text }, index) => (
                    <div key={key} className="space-y-1.5">
                      <div className="flex items-start gap-2">
                        <div className="min-w-0 flex-1">
                          <ChatText
                            id={`${id}-message-${key}`}
                            label={messages.length > 1 ? `Message ${index + 1}` : "Message"}
                            value={text}
                            placeholder="Join our Discord: discord.gg/yourserver"
                            offered={offered}
                            onChange={(next) => setMessage(key, next)}
                          />
                        </div>
                        {messages.length > 1 && (
                          <IconButton type="button" variant="ghost" label={`Remove message ${index + 1}`} onClick={() => update((now) => ({ ...now, messages: now.messages.filter((message) => message.key !== key) }))}>
                            <Trash2 />
                          </IconButton>
                        )}
                      </div>
                      <FieldError>{errors.messages?.key === key && errors.messages.text}</FieldError>
                    </div>
                  ))}
                  {messages.length < TIMER_LIMITS.messages && (
                    <Button
                      type="button"
                      variant="outline"
                      className="h-11 md:h-9"
                      onClick={() => update((now) => ({ ...now, messages: [...now.messages, { key: Math.max(...now.messages.map(({ key }) => key)) + 1, text: "" }] }))}
                    >
                      <Plus aria-hidden />
                      Add another message
                    </Button>
                  )}
                </fieldset>
              </div>

              <TimerExample {...draft} />

              <div className="space-y-6 md:px-6 md:pb-6">
                <div className="grid gap-4 sm:grid-cols-2">
                  <NumberField
                    id={`${id}-every`}
                    label="How often"
                    unit="minutes"
                    help="The first time comes this long after you go live."
                    value={draft.everyMinutes}
                    min={TIMER_LIMITS.minMinutes}
                    max={TIMER_LIMITS.maxMinutes}
                    error={errors.every_minutes}
                    onChange={(everyMinutes) => change({ everyMinutes })}
                  />
                  <NumberField
                    id={`${id}-chat`}
                    label="Wait for chat"
                    unit="messages"
                    help="It waits until your viewers sent this many since its last one. 0 is always."
                    value={draft.minChatMessages}
                    min={0}
                    max={TIMER_LIMITS.maxChatMessages}
                    error={errors.min_chat_messages}
                    onChange={(minChatMessages) => change({ minChatMessages })}
                  />
                </div>
                <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
                  <div className="space-y-0.5">
                    <Label htmlFor={`${id}-highlight`}>Highlight it</Label>
                    <p id={`${id}-highlight-help`} className="text-muted-foreground text-sm">
                      It stands out as an announcement. Twitch shows it with your name instead of the bot&apos;s.
                    </p>
                  </div>
                  <Switch
                    id={`${id}-highlight`}
                    checked={draft.highlight}
                    onCheckedChange={(highlight) => change({ highlight })}
                    aria-describedby={`${id}-highlight-help`}
                    className="relative after:absolute after:-inset-x-1.5 after:-inset-y-3.5"
                  />
                </div>
              </div>
            </div>
          </div>
          <div className="space-y-3 border-t p-4 sm:px-6">
            <FieldError>{errors.form}</FieldError>
            <DialogFooter className="flex-row justify-end">
              <Button type="button" variant="ghost" className="h-11 md:h-9" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" className="h-11 md:h-9" disabled={pending}>
                {pending ? "Saving…" : timer ? "Save" : "Make timer"}
              </Button>
            </DialogFooter>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

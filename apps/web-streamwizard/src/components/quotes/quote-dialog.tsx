"use client";

import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, Label, Spinner, Textarea } from "@repo/ui";
import { QUOTE_LIMITS } from "@repo/schemas/quotes";
import type { Quote } from "@repo/supabase/queries/quotes/quotes";
import { localClock } from "@repo/workflows/schedule/schedule";
import { type FormEvent, useId, useState } from "react";
import { saveQuote } from "@/actions/commands/quotes";
import { useActionTransition } from "@/hooks/use-action-transition";
import { browserTimeZone } from "@/lib/workflows/time-zone";

/** The window to add a quote, or to change one. Mounted while it is open, so it starts fresh. */
export function QuoteDialog({ quote, onClose }: { quote: Quote | null; onClose(): void }) {
  const id = useId();
  const [text, setText] = useState(quote?.text ?? "");
  const [game, setGame] = useState(quote?.game ?? "");
  const [date, setDate] = useState(() => quote?.quoted_on ?? localClock(new Date(), browserTimeZone()).date);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useActionTransition();

  const save = (event: FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await saveQuote({ id: quote?.id ?? null, text, game, date });
      if (result.error) setError(result.error);
      else onClose();
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form onSubmit={save} className="space-y-6">
          <DialogHeader>
            <DialogTitle>{quote ? `Change quote #${quote.number}` : "New quote"}</DialogTitle>
            <DialogDescription>{quote ? "Its number stays the same." : "It gets a number by itself."}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor={`${id}-text`}>What was said</Label>
              <Textarea
                id={`${id}-text`}
                value={text}
                onChange={({ target }) => setText(target.value)}
                maxLength={QUOTE_LIMITS.text}
                rows={3}
                required
                placeholder="I'm not lost, I'm exploring"
                aria-describedby={error ? `${id}-error` : undefined}
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor={`${id}-game`}>Game (optional)</Label>
                <Input id={`${id}-game`} className="h-11 md:h-9" value={game} onChange={({ target }) => setGame(target.value)} maxLength={QUOTE_LIMITS.game} placeholder="Minecraft" />
              </div>
              <div className="space-y-2">
                <Label htmlFor={`${id}-date`}>Date</Label>
                <Input id={`${id}-date`} type="date" className="h-11 md:h-9" value={date} onChange={({ target }) => setDate(target.value)} required />
              </div>
            </div>
            {error && (
              <p id={`${id}-error`} role="alert" className="text-destructive text-sm">
                {error}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" className="h-11 md:h-9" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className="h-11 md:h-9" disabled={pending}>
              {pending && <Spinner aria-hidden />}
              Save quote
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

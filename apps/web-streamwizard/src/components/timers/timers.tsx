"use client";

import { Alert, AlertDescription, AlertTitle, Button, Card, cn, Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@repo/ui";
import { TIMER_LIMITS } from "@repo/schemas/chat-timers";
import type { ChatTimer } from "@repo/supabase/queries/commands/chat-timers";
import { CircleAlert, KeyRound, Plus, Timer } from "lucide-react";
import { useMemo, useOptimistic, useState } from "react";
import { toast } from "sonner";
import { deleteTimer, switchTimer } from "@/actions/commands/timers";
import { CommandCards } from "@/components/shared/commands/command-cards";
import { ValueText } from "@/components/shared/fields/value-pill";
import { OnOffSwitch } from "@/components/shared/on-off-switch";
import { RowMenu } from "@/components/shared/row-menu";
import { TwitchConnectButton } from "@/components/shared/twitch/twitch-scope-banner";
import { useActionTransition } from "@/hooks/use-action-transition";
import { minutesText, offeredInTimer } from "@/lib/commands/timers";
import type { TimerItem, TimersPageData } from "@/server/commands/timers";
import { TimerWindow } from "./timer-window";

type TimerRowProps = TimerItem & { labels: Map<string, string>; onEdit(): void };

function TimerRow({ timer, status, labels, onEdit }: TimerRowProps) {
  const [on, setOn] = useOptimistic(timer.enabled);
  const [, startTransition] = useActionTransition();
  const others = timer.messages.length - 1;

  const toggle = (enabled: boolean) =>
    startTransition(async () => {
      setOn(enabled);
      const { error } = await switchTimer({ id: timer.id, enabled });
      if (error) toast.error(error);
    });
  const remove = () =>
    startTransition(async () => {
      const { error } = await deleteTimer(timer.id);
      if (error) toast.error(error);
    });

  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-3 p-4">
      <div className="min-w-48 flex-1 space-y-0.5">
        <h3 className="text-sm font-medium [overflow-wrap:anywhere]">{timer.name}</h3>
        <p className="text-muted-foreground line-clamp-2 text-sm [overflow-wrap:anywhere]">
          <ValueText text={timer.messages[0] ?? ""} labels={labels} />
        </p>
        <p className={cn("text-muted-foreground flex flex-wrap items-center gap-x-1.5 text-xs [overflow-wrap:anywhere]", status?.isProblem && "text-destructive")}>
          {status?.isProblem && <CircleAlert className="size-3.5 shrink-0" aria-hidden />}
          {[!status?.isProblem && `Every ${minutesText(timer.every_minutes)}`, !status?.isProblem && others > 0 && `${others + 1} messages in turn`, status?.text].filter(Boolean).join(" · ")}
        </p>
      </div>
      <div className="flex w-full items-center justify-end gap-2 sm:w-auto">
        <OnOffSwitch name={timer.name} on={on} onToggle={toggle} />
        <RowMenu name={timer.name} onEdit={onEdit} remove={{ label: "Delete", title: `Delete ${timer.name}?`, text: "The bot stops saying this. You can't undo it.", onConfirm: remove }} />
      </div>
    </li>
  );
}

/** The Timers tab: what the bot says by itself while they are live. */
export function Timers({ timers, commands, channelValues, toHighlight }: TimersPageData) {
  const [editing, setEditing] = useState<{ timer: ChatTimer | null } | null>(null);
  const offered = useMemo(() => offeredInTimer(channelValues), [channelValues]);
  const labels = useMemo(() => new Map(offered.map(({ path, label }) => [path, label])), [offered]);
  const waiting = toHighlight.length > 0 ? timers.filter(({ timer }) => timer.enabled && timer.highlight) : [];
  const isFull = timers.length >= TIMER_LIMITS.timers;
  const add = () => setEditing({ timer: null });

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Timers</h1>
          <p className="text-muted-foreground text-sm">The bot says these in your Twitch chat by itself, while you&apos;re live.</p>
          {isFull && <p className="text-sm">You have {TIMER_LIMITS.timers} timers, the most you can have.</p>}
        </div>
        {timers.length > 0 && (
          <Button className="h-11 md:h-9" onClick={add} disabled={isFull}>
            <Plus aria-hidden />
            New timer
          </Button>
        )}
      </div>

      {waiting.length > 0 && (
        <Alert>
          <KeyRound aria-hidden />
          <AlertTitle>Twitch needs your OK</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span className="min-w-48 flex-1">We can&apos;t highlight messages in your chat yet, so {waiting.map(({ timer }) => timer.name).join(", ")} can&apos;t say anything.</span>
            <TwitchConnectButton feature={toHighlight} next="/dashboard/commands/timers" className="h-11 shrink-0 md:h-8" />
          </AlertDescription>
        </Alert>
      )}

      <Card className="gap-0 overflow-hidden py-0">
        {timers.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Timer aria-hidden />
              </EmptyMedia>
              <EmptyTitle>No timers yet</EmptyTitle>
              <EmptyDescription>Make one for what new viewers should know, like your Discord or your schedule.</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button className="h-11 md:h-9" onClick={add}>
                Make your first timer
              </Button>
            </EmptyContent>
          </Empty>
        ) : (
          <ul className="divide-y" aria-label="Your timers">
            {timers.map((item) => (
              <TimerRow key={item.timer.id} {...item} labels={labels} onEdit={() => setEditing({ timer: item.timer })} />
            ))}
          </ul>
        )}
      </Card>

      <CommandCards commands={commands} label="Commands for timers" />

      {editing && <TimerWindow timer={editing.timer} offered={offered} onClose={() => setEditing(null)} />}
    </div>
  );
}

"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Ticket } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Card,
  Switch,
} from "@repo/ui";
import { setDiscordTickets } from "@/actions/discord/tickets";
import { AddBotButton } from "@/components/discord/add-bot-button";
import { ProblemList } from "@/components/discord/parts/problem-list";
import { useActionTransition } from "@/hooks/use-action-transition";
import { requestOrFail } from "@/lib/actions/guard-request";

interface TicketsHeadProps {
  guildId: string;
  enabled: boolean;
  openTickets: number;
  problems: string[];
  missesPermission: boolean;
}

function whatStays(openTickets: number): string {
  const open = openTickets === 0 ? "" : openTickets === 1 ? "The one open ticket stays open, and you can still answer and close it. " : `The ${openTickets} open tickets stay open, and you can still answer and close them. `;
  return `${open}The panels stay in Discord, but nobody can open a new ticket with them until you switch this on again.`;
}

/** The switch of tickets, and what stands in their way. */
export function TicketsHead({ guildId, enabled: saved, openTickets, problems, missesPermission }: TicketsHeadProps) {
  const [enabled, setEnabled] = useState(saved);
  const [asking, setAsking] = useState(false);
  const [pending, startTransition] = useActionTransition();

  function toggle(next: boolean) {
    setEnabled(next);
    startTransition(async () => {
      const answer = await requestOrFail(
        () => setDiscordTickets({ guildId, enabled: next }),
        (error) => ({ success: false as const, error }),
        `StreamWizard didn't answer. Reload the page to see if tickets are ${next ? "on" : "off"} before you try again.`,
      );
      if (!answer.success) {
        setEnabled(!next);
        toast.error(answer.error, { duration: 10_000 });
      } else {
        toast.success(`Tickets are ${next ? "on" : "off"}.${answer.botKnows ? "" : " It can take up to a minute before the bot knows."}`);
      }
    });
  }

  return (
    <Card className="gap-3 p-4">
      <div className="flex items-start gap-4">
        <div className="bg-muted flex h-10 w-10 shrink-0 items-center justify-center rounded-lg">
          <Ticket aria-hidden className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="font-medium">Tickets</h2>
          <p className="text-muted-foreground text-sm" data-record="true">
            People press a button and get a private channel with your team.
          </p>
          {openTickets > 0 && (
            <p className="text-muted-foreground mt-1 text-xs">
              {openTickets} open {openTickets === 1 ? "ticket" : "tickets"} right now
            </p>
          )}
        </div>
        <Switch checked={enabled} disabled={pending} onCheckedChange={(next) => (next ? toggle(true) : setAsking(true))} aria-label="Tickets, on or off" />
      </div>
      <ProblemList problems={problems} />
      {missesPermission && (
        <AddBotButton guildId={guildId} variant="outline" size="sm" className="h-11 self-start md:h-8">
          Add permissions
        </AddBotButton>
      )}
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Switch tickets off?</AlertDialogTitle>
            <AlertDialogDescription>{whatStays(openTickets)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep them on</AlertDialogCancel>
            <AlertDialogAction onClick={() => toggle(false)}>Switch off</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

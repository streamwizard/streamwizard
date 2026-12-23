"use client";

import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@repo/ui";
import { changeTicketFromDashboard } from "@/actions/discord/tickets";
import { LocalTime } from "@/components/shared/local-time";
import { toastResult } from "@/components/discord/toast-result";
import { useActionTransition } from "@/hooks/use-action-transition";

interface TicketCloseRequestProps {
  ticketNumber: number;
  requestedAt: string;
  expiresAt: string | null;
  requestedBy: string;
  /** The admin's Discord account is linked, so the bot can act as them. */
  linked: boolean;
}

/** The opener asked to close the ticket. Same accept and reject as the buttons in Discord. */
export function TicketCloseRequest({ ticketNumber, requestedAt, expiresAt, requestedBy, linked }: TicketCloseRequestProps) {
  const [pending, start] = useActionTransition();

  const answer = (change: "close-accept" | "close-reject", done: string) =>
    start(async () => {
      toastResult(await changeTicketFromDashboard(ticketNumber, change, {}), done);
    });

  return (
    <Card className="border-amber-500/50">
      <CardHeader>
        <CardTitle className="text-base">Close request</CardTitle>
        <CardDescription>
          {requestedBy} asked to close this ticket on <LocalTime iso={requestedAt} />.
          {expiresAt && (
            <>
              {" "}
              Without an answer it lapses on <LocalTime iso={expiresAt} /> and the ticket stays open.
            </>
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-2">
        <Button size="sm" className="h-11 md:h-8" disabled={pending || !linked} onClick={() => answer("close-accept", "Ticket closed. Conversation saved.")}>
          {pending ? "Working…" : "Accept and close"}
        </Button>
        <Button size="sm" variant="outline" className="h-11 md:h-8" disabled={pending || !linked} onClick={() => answer("close-reject", "Kept open.")}>
          Keep it open
        </Button>
      </CardContent>
    </Card>
  );
}

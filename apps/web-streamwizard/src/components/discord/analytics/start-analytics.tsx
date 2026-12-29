"use client";

import { toast } from "sonner";
import { Button } from "@repo/ui/components/ui/button";
import { Card } from "@repo/ui/components/ui/card";
import { startDiscordAnalytics } from "@/actions/discord/analytics";
import { useActionTransition } from "@/hooks/use-action-transition";
import { browserTimeZone } from "@/lib/workflows/time-zone";

/** Before the counting is on: what it gives, what is saved, and the one button. */
export function StartAnalytics({ guildId, wasOn }: { guildId: string; /** There are numbers from before it was stopped. */ wasOn: boolean }) {
  const [pending, startTransition] = useActionTransition();

  function start() {
    startTransition(async () => {
      const answer = await startDiscordAnalytics({ guildId, timeZone: browserTimeZone() });
      if (!answer.success) toast.error(answer.error, { duration: 10_000 });
      else toast.success(wasOn ? "We count from now on." : "We count from now on, and read your last 30 days.");
    }, "StreamWizard didn't answer. Reload the page to see if it's on before you try again.");
  }

  return (
    <Card className="max-w-3xl gap-4 p-4">
      <div className="space-y-2 text-sm">
        <h2 className="text-lg font-semibold" data-record="true">
          How busy is your server?
        </h2>
        <p data-record="true">
          See your busiest channels and hours, how many people join, and what your streams do for your server.
        </p>
        <p className="text-muted-foreground" data-record="true">
          We only add up numbers. We don&apos;t save who wrote or talked, or what they said. Private channels don&apos;t count,
          unless you want them to.
        </p>
        <p className="text-muted-foreground" data-record="true">
          {wasOn
            ? "You stopped the counting. What we counted before is still there, and comes back when you start again."
            : "When you start, we read the messages of your last 30 days once and add them up too. Time in voice and new members count from then on: Discord doesn't keep those."}
        </p>
      </div>
      <Button variant="outline" className="h-11 self-start md:h-9" disabled={pending} onClick={start}>
        {pending ? "Starting…" : "Start counting"}
      </Button>
    </Card>
  );
}

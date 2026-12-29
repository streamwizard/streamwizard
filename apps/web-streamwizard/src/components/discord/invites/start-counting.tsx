"use client";

import { toast } from "sonner";
import { Button, Card } from "@repo/ui";
import { setDiscordFeature } from "@/actions/discord/features";
import { startDiscordInstall } from "@/actions/discord/install";
import { useActionTransition } from "@/hooks/use-action-transition";

interface StartCountingProps {
  guildId: string;
  /** The bot doesn't have Manage Server yet. */
  asksPermission: boolean;
}

/** What the page shows before the counting is switched on: what it gives, what it needs, and the one button. */
export function StartCounting({ guildId, asksPermission }: StartCountingProps) {
  const [pending, startTransition] = useActionTransition();

  function switchOn() {
    startTransition(async () => {
      // First the way to Discord: without it, switching on would count nothing.
      const visit = asksPermission ? await startDiscordInstall({ guildId, feature: "invites" }) : null;
      if (visit && !visit.success) {
        toast.error(visit.error, { duration: 10_000 });
        return;
      }
      const answer = await setDiscordFeature({ guildId, feature: "invites", enabled: true });
      if (!answer.success) toast.error(answer.error, { duration: 10_000 });
      else if (visit) window.location.assign(visit.url);
      else toast.success("We count from now on.");
    }, "StreamWizard didn't answer. Reload the page to see if it's on before you try again.");
  }

  return (
    <Card className="max-w-3xl gap-4 p-4">
      <div className="space-y-2 text-sm">
        <h2 className="text-lg font-semibold" data-record="true">
          Which link brings people in?
        </h2>
        <p data-record="true">
          Put one invite link in your Instagram bio and another one under your TikToks. This page shows how many people joined
          through each of them, and how many are still in your server.
        </p>
        <p className="text-muted-foreground" data-record="true">
          We count from the moment you switch this on. Discord doesn&apos;t say how people came in before that.
        </p>
        {asksPermission && (
          <p className="text-muted-foreground" data-record="true">
            The bot can&apos;t see yet how often a link was used. Discord asks you to allow that, and brings you back here.
          </p>
        )}
      </div>
      <Button className="h-11 self-start md:h-9" disabled={pending} onClick={switchOn}>
        {asksPermission ? "Switch on at Discord" : "Switch on"}
      </Button>
    </Card>
  );
}

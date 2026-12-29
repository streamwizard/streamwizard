"use client";

import { useId, useState } from "react";
import { Settings } from "lucide-react";
import { toast } from "sonner";
import { Button, Dialog, DialogTrigger, Label, Switch } from "@repo/ui";
import { setDiscordLeaderboard, stopDiscordMembers } from "@/actions/discord/analytics-members";
import { useActionTransition } from "@/hooks/use-action-transition";
import { WindowContent } from "./window-content";

const LOST = "StreamWizard didn't answer. Reload the page to see what is saved before you try again.";

/** Whether the members can see the list too, and the way to stop. */
export function MembersSettings({ guildId, leaderboardOn }: { guildId: string; leaderboardOn: boolean }) {
  const id = useId();
  const [pending, startTransition] = useActionTransition();

  function run(job: () => Promise<{ success: true } | { success: false; error: string }>, done: string) {
    startTransition(async () => {
      const answer = await job();
      if (answer.success) toast.success(done);
      else toast.error(answer.error, { duration: 10_000 });
    }, LOST);
  }

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="h-11 md:h-8">
          <Settings aria-hidden />
          Settings
        </Button>
      </DialogTrigger>
      <WindowContent title="Counting per member" description="Members see their own numbers with /rank, and can say no with /privacy.">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <Label htmlFor={`${id}-list`}>Let everybody see the list</Label>
            <p className="text-muted-foreground text-sm" data-record="true">
              Anybody in your server can then use /leaderboard. Off: only you see who is most active.
            </p>
          </div>
          <Switch
            id={`${id}-list`}
            checked={leaderboardOn}
            disabled={pending}
            onCheckedChange={(enabled) =>
              run(() => setDiscordLeaderboard({ guildId, enabled }), enabled ? "/leaderboard is on. It can take a minute to show up in Discord." : "/leaderboard is off.")
            }
          />
        </div>
        <div className="space-y-3 border-t pt-4">
          <p className="text-sm" data-record="true">
            Turning this off deletes what we counted per member. You can&apos;t get it back. The totals of your server stay.
          </p>
          <Button variant="destructive" className="h-11 md:h-9" disabled={pending} onClick={() => run(() => stopDiscordMembers({ guildId }), "Off, and the numbers per member are deleted.")}>
            Turn off and delete
          </Button>
        </div>
      </WindowContent>
    </Dialog>
  );
}

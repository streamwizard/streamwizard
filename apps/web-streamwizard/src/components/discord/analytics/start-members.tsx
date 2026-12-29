"use client";

import { useId, useState } from "react";
import { toast } from "sonner";
import { Button, Dialog, DialogFooter, DialogTrigger, Label } from "@repo/ui";
import { startDiscordMembers } from "@/actions/discord/analytics-members";
import { ChannelPicker } from "@/components/discord/parts/channel-picker";
import { useActionTransition } from "@/hooks/use-action-transition";
import { memberNoticeLines } from "@/lib/discord/analytics/member-notice";
import { Panel } from "./panel";
import { WindowContent } from "./window-content";

/** Counting per member is off: what it gives, and what it means for the members. */
export function StartMembers({ guildId, className }: { guildId: string; className?: string }) {
  return (
    <Panel id="members" title="Most active members" className={className}>
      <p data-record="true">
        See who writes, reacts and talks most, how many of your members are active, and who keeps coming back.
      </p>
      <p className="text-muted-foreground" data-record="true">
        For this we have to count per member, so it is off until you turn it on. Your members are told first, and each of them can say no.
      </p>
      <Dialog>
        <DialogTrigger asChild>
          <Button variant="outline" className="h-11 self-start md:h-9">
            Count per member
          </Button>
        </DialogTrigger>
        <WindowContent title="Count per member" description="The bot first posts this in your server, so everybody knows.">
          <StartForm guildId={guildId} />
        </WindowContent>
      </Dialog>
    </Panel>
  );
}

function StartForm({ guildId }: { guildId: string }) {
  const id = useId();
  const [channelId, setChannelId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useActionTransition();

  function start() {
    if (!channelId) return setError("Pick a channel that all your members can see.");
    setError(null);
    startTransition(async () => {
      const answer = await startDiscordMembers({ guildId, channelId });
      if (!answer.success) return setError(answer.error);
      toast.success("Your members are told, and we count from now on.");
    }, "StreamWizard didn't answer. Look in Discord if the message is there before you try again.");
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        start();
      }}
    >
      <blockquote className="bg-muted space-y-2 rounded-lg p-3 text-sm">
        {memberNoticeLines().map((line, index) => (
          <p key={line} className={index === 0 ? "font-medium" : undefined}>
            {line}
          </p>
        ))}
      </blockquote>
      <div className="space-y-2">
        <Label htmlFor={`${id}-channel`}>Where to post it</Label>
        <ChannelPicker id={`${id}-channel`} value={channelId} onChange={setChannelId} disabled={pending} />
        <p className="text-muted-foreground text-sm" data-record="true">
          Pick a channel that everybody can see.
        </p>
      </div>
      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button type="submit" className="h-11 md:h-9" disabled={pending}>
          {pending ? "Starting…" : "Post it and start"}
        </Button>
      </DialogFooter>
    </form>
  );
}

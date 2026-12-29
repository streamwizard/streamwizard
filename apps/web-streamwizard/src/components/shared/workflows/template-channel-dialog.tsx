"use client";

import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Label, Skeleton } from "@repo/ui";
import type { TemplateDiscord } from "@repo/workflows/templates/template";
import { useId, useState } from "react";
import { readDiscordChoicesNow } from "@/actions/discord/live";
import { OptionPicker } from "@/components/shared/fields/option-picker";
import { useLoad } from "@/hooks/workflows/use-load";
import type { DiscordServerChoices } from "@/lib/workflows/discord-choices";
import { pickOptions, unreadServers } from "@/lib/workflows/discord-pick";

async function readChoices() {
  const now = await readDiscordChoicesNow();
  return now ? { data: now.choices, error: null } : { data: null, error: "Couldn't ask Discord for your channels. Try again in a minute." };
}

/** The picked channel, and with more than one server also the server it is in. */
export function pickedDiscord(servers: readonly DiscordServerChoices[], channelId: string): TemplateDiscord {
  const server = servers.find(({ channels }) => channels.some(({ id }) => id === channelId));
  return servers.length > 1 && server ? { serverId: server.id, channelId } : { channelId };
}

type ChannelFormProps = { servers: DiscordServerChoices[]; busy: boolean; onMake(discord: TemplateDiscord): void };

export function ChannelForm({ servers, busy, onMake }: ChannelFormProps) {
  const id = useId();
  const [channelId, setChannelId] = useState("");
  const input = { kind: "channel", servers } as const;
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor={id}>Channel</Label>
        <OptionPicker id={id} value={channelId} options={pickOptions(input)} placeholder="Pick a channel" onChange={setChannelId} />
        {unreadServers(input).map((problem) => (
          <p key={problem} className="text-muted-foreground text-xs" data-record="true">
            {problem}
          </p>
        ))}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" className="h-11 md:h-9" disabled={busy} onClick={() => onMake({})}>
          Pick it later
        </Button>
        <Button type="button" className="h-11 md:h-9" disabled={busy || channelId === ""} onClick={() => onMake(pickedDiscord(servers, channelId))}>
          Make workflow
        </Button>
      </DialogFooter>
    </>
  );
}

type ChannelBodyProps = Omit<ChannelFormProps, "servers"> & {
  /** Only the channels of this server. */
  serverId?: string;
};

function ChannelBody({ serverId, ...props }: ChannelBodyProps) {
  // Asked when the window opens: most visits to the page never need Discord's lists.
  const choices = useLoad(readChoices);
  if (choices.status === "ready") return <ChannelForm servers={choices.data.filter(({ id }) => !serverId || id === serverId)} {...props} />;
  if (choices.status === "loading") return <Skeleton className="h-9 w-full" role="status" aria-label="Loading your channels" />;
  return (
    <div className="space-y-3" role="alert">
      <p className="text-sm">{choices.error}</p>
      <Button type="button" variant="outline" className="h-11 md:h-9" onClick={choices.retry}>
        Try again
      </Button>
    </div>
  );
}

type TemplateChannelDialogProps = ChannelBodyProps & {
  /** Null keeps the window closed. */
  template: { name: string } | null;
  onClose(): void;
};

/** Asks which channel a template posts in, before the workflow is made. */
export function TemplateChannelDialog({ template, onClose, ...form }: TemplateChannelDialogProps) {
  return (
    <Dialog open={template !== null} onOpenChange={(open) => !open && !form.busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle data-record="true">Where should it post?</DialogTitle>
          <DialogDescription data-record="true">
            &quot;{template?.name}&quot; posts in your Discord. You can change the channel in the workflow later.
          </DialogDescription>
        </DialogHeader>
        <ChannelBody {...form} />
      </DialogContent>
    </Dialog>
  );
}

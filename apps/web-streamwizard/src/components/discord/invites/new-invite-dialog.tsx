"use client";

import { type FormEvent, useId, useState } from "react";
import { Copy, Plus } from "lucide-react";
import { toast } from "sonner";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Input,
  Label,
} from "@repo/ui";
import { createDiscordInviteLink } from "@/actions/discord/invites";
import { ChannelPicker } from "@/components/discord/parts/channel-picker";
import { useActionTransition } from "@/hooks/use-action-transition";
import { inviteUrl } from "@/lib/discord/invites/overview";
import { INVITE_NAME_MAX } from "@/schemas/discord/invites";
import { copyInvite } from "./copy-invite";

/** Where most streamers share a link. One press fills in the name. */
const PLACES = ["Instagram", "TikTok", "YouTube", "X", "Twitch panel"];

/** A new link for one place, so its joins are counted apart from all others. */
export function NewInviteDialog({ guildId }: { guildId: string }) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState<string | null>(null);

  function change(next: boolean) {
    setOpen(next);
    if (next) setUrl(null);
  }

  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogTrigger asChild>
        <Button className="h-11 md:h-9">
          <Plus aria-hidden />
          New link
        </Button>
      </DialogTrigger>
      <DialogContent>
        {url ? <Made url={url} onDone={() => setOpen(false)} /> : <NewInviteForm guildId={guildId} onMade={setUrl} />}
      </DialogContent>
    </Dialog>
  );
}

function NewInviteForm({ guildId, onMade }: { guildId: string; onMade(url: string): void }) {
  const id = useId();
  const [name, setName] = useState("");
  const [channelId, setChannelId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useActionTransition();

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return setError("Give the link a name, so you know where you shared it.");
    if (!channelId) return setError("Pick the channel people see first.");
    setError(null);
    startTransition(async () => {
      const answer = await createDiscordInviteLink({ guildId, name, channelId });
      if (!answer.success) {
        setError(answer.error);
        return;
      }
      if (!answer.named) toast.error("The link works, but we couldn't save its name. Give it one in the list.", { duration: 10_000 });
      onMade(inviteUrl(answer.code));
    }, "StreamWizard didn't answer. Reload the page to see if the link is there before you make another one.");
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <DialogHeader>
        <DialogTitle data-record="true">New invite link</DialogTitle>
        <DialogDescription data-record="true">
          One link per place, so you see which one works. It never runs out, and you can delete it in Discord.
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-2">
        <Label htmlFor={`${id}-name`}>Where will you share it?</Label>
        <Input
          id={`${id}-name`}
          className="h-11 md:h-9"
          value={name}
          maxLength={INVITE_NAME_MAX}
          placeholder="Instagram"
          onChange={(event) => setName(event.target.value)}
        />
        <div className="flex flex-wrap gap-2">
          {PLACES.map((place) => (
            <Button key={place} type="button" size="sm" variant={name === place ? "secondary" : "outline"} className="h-10 md:h-7" onClick={() => setName(place)}>
              {place}
            </Button>
          ))}
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${id}-channel`}>Channel people see first</Label>
        <ChannelPicker id={`${id}-channel`} value={channelId} onChange={setChannelId} />
      </div>
      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button type="submit" className="h-11 md:h-9" disabled={pending}>
          {pending ? "Making it…" : "Make link"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function Made({ url, onDone }: { url: string; onDone(): void }) {
  return (
    <div className="space-y-5">
      <DialogHeader>
        <DialogTitle data-record="true">Your link is ready</DialogTitle>
        <DialogDescription data-record="true">Share it in that one place only. Everybody who joins with it is counted here.</DialogDescription>
      </DialogHeader>
      <div className="flex gap-2">
        <Input readOnly aria-label="Your invite link" value={url} className="h-11 font-mono text-sm md:h-9" onFocus={(event) => event.target.select()} />
        <Button type="button" autoFocus className="h-11 md:h-9" onClick={() => copyInvite(url)}>
          <Copy aria-hidden />
          Copy
        </Button>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" className="h-11 md:h-9" onClick={onDone}>
          Done
        </Button>
      </DialogFooter>
    </div>
  );
}

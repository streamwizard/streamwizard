"use client";

import { useId, useState } from "react";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { Button, Card, IconButton, Input, Label } from "@repo/ui";
import { placeDiscordLinkMessage } from "@/actions/discord/roles";
import { TAKE_DOWN } from "@/components/discord/messages/take-down-message";
import { ChannelPicker } from "@/components/discord/parts/channel-picker";
import { useActionTransition } from "@/hooks/use-action-transition";
import { requestOrFail } from "@/lib/actions/guard-request";

interface ConnectTwitchProps {
  guildId: string;
  /** Members of this server who connected their accounts. */
  connected: number;
  /** Where the message is, or null when it isn't posted. */
  channelId: string | null;
  linkUrl: string;
}

function connectedText(count: number): string {
  if (count === 0) return "Nobody in this server is connected yet.";
  if (count === 1) return "1 member of this server is connected.";
  return `${count.toLocaleString("en-US")} members of this server are connected.`;
}

/** How viewers get their roles, and the two ways to tell them: a message from the bot, or the link. */
export function ConnectTwitch({ guildId, connected, channelId, linkUrl }: ConnectTwitchProps) {
  return (
    <section className="space-y-3">
      <h2 className="font-medium">How it works</h2>
      <Card className="gap-5 p-4">
        <div className="space-y-2 text-sm">
          <p className="text-muted-foreground" data-record="true">
            Your viewers connect their Twitch account once. After that their roles come and go by themselves: somebody subs
            and gets the role, the sub ends and it&apos;s gone.
          </p>
          <p className="font-medium">{connectedText(connected)}</p>
        </div>
        <LinkMessage guildId={guildId} channelId={channelId} />
        <LinkToCopy url={linkUrl} />
      </Card>
    </section>
  );
}

function LinkMessage({ guildId, channelId }: Pick<ConnectTwitchProps, "guildId" | "channelId">) {
  const id = useId();
  // Undefined: they picked nothing yet, so the field shows where the message is.
  const [picked, setPicked] = useState<string | null>();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useActionTransition();
  const chosen = picked === undefined ? channelId : picked;
  const isThere = channelId !== null && chosen === channelId;

  function place(next: string | null, done: string) {
    setError(null);
    startTransition(async () => {
      const answer = await requestOrFail(
        () => placeDiscordLinkMessage({ guildId, channelId: next }),
        (message) => ({ success: false as const, error: message }),
        "StreamWizard didn't answer. Look in Discord if the message is there before you try again.",
      );
      if (!answer.success) return setError(answer.error);
      setPicked(undefined);
      toast.success(done);
    });
  }

  return (
    <div className="space-y-2">
      <Label htmlFor={id}>Post the &quot;Connect your Twitch account&quot; message</Label>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
        <div className="min-w-0 flex-1">
          <ChannelPicker
            id={id}
            value={chosen}
            onChange={(next) => {
              setPicked(next);
              setError(null);
            }}
            disabled={pending}
          />
        </div>
        <div className="flex shrink-0 gap-2">
          <Button
            className="h-11 md:h-9"
            variant={isThere ? "outline" : "default"}
            disabled={pending || !chosen}
            onClick={() => chosen && place(chosen, "The message is in your server.")}
          >
            {channelId === null ? "Post" : isThere ? "Post again" : "Move here"}
          </Button>
          {channelId !== null && (
            <Button
              className="h-11 md:h-9"
              variant="ghost"
              disabled={pending}
              onClick={() => place(null, "The message is gone. Everybody who connected stays connected.")}
            >
              {TAKE_DOWN}
            </Button>
          )}
        </div>
      </div>
      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      <p className="text-muted-foreground text-xs" data-record="true">
        {isThere && "The message is in this channel now. Did somebody delete it in Discord? Then post it again."}
        {!isThere && channelId !== null && "The bot posts it in the channel you pick here, and deletes the one that is up now."}
        {channelId === null && "The bot posts it with a button that takes people to the page where they connect."}
      </p>
    </div>
  );
}

function LinkToCopy({ url }: { url: string }) {
  const id = useId();

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Link copied.");
    } catch {
      toast.error("Couldn't copy it. Select the link and copy it yourself.");
    }
  }

  return (
    <div className="space-y-2">
      <Label htmlFor={id}>Or share the link yourself</Label>
      <div className="flex items-center gap-2">
        <Input id={id} readOnly value={url} onFocus={(event) => event.currentTarget.select()} className="h-11 md:h-9" />
        <IconButton label="Copy link" variant="outline" className="md:size-9" onClick={copy}>
          <Copy aria-hidden className="h-4 w-4" />
        </IconButton>
      </div>
    </div>
  );
}

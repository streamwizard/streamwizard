"use client";

import { Button, Card, Label, Skeleton } from "@repo/ui";
import { Suspense, use, useId, useState } from "react";
import { placeQueueCard } from "@/actions/commands/queue-card";
import { FieldError } from "@/components/shared/commands/field-error";
import { PlatformLabel } from "@/components/shared/commands/platform-label";
import { OptionPicker } from "@/components/shared/fields/option-picker";
import { useActionTransition } from "@/hooks/use-action-transition";
import { DISCORD_HOME } from "@/lib/discord/pages";
import { cardPlace } from "@/lib/commands/queue";
import type { DiscordOptions, DiscordServerChoices, DiscordServerRef } from "@/lib/workflows/discord-choices";
import type { QueueDiscord } from "@/server/commands/queue-discord";

type ServerRowProps = {
  server: DiscordServerRef;
  /** The channel the message is in. Null when it isn't posted. */
  postedIn: string | null;
  showName: boolean;
};

function ServerFields({ server, postedIn, showName, choices }: ServerRowProps & { choices: Promise<DiscordServerChoices[]> }) {
  const id = useId();
  const lists = use(choices).find((one) => one.id === server.id);
  const [picked, setPicked] = useState(postedIn ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useActionTransition();
  const { options, isLost } = cardPlace(lists, picked);
  const isPosted = postedIn !== null;

  const place = (channelId: string | null) =>
    startTransition(async () => {
      const answer = await placeQueueCard({ guildId: server.id, channelId });
      setError(answer.success ? null : answer.error);
      if (answer.success && channelId === null) setPicked("");
    });

  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{showName ? server.name : isPosted ? "It's in this channel" : "Pick a channel"}</Label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="min-w-0 flex-1">
          <OptionPicker
            id={id}
            value={picked}
            options={options}
            placeholder={isLost ? "Hidden or deleted channel" : "Pick a channel"}
            onChange={(channelId) => {
              setPicked(channelId);
              setError(null);
            }}
          />
        </div>
        {(!isPosted || picked !== postedIn) && (
          <Button className="h-11 md:h-9" disabled={pending || picked === "" || isLost} onClick={() => place(picked)}>
            {isPosted ? "Move it here" : "Post it"}
          </Button>
        )}
        {isPosted && (
          <Button variant="outline" className="h-11 md:h-9" disabled={pending} onClick={() => place(null)}>
            Take it away
          </Button>
        )}
      </div>
      <FieldError>{error ?? lists?.problem}</FieldError>
    </div>
  );
}

function Servers({ discord: { servers, choices }, cards }: { discord: DiscordOptions; cards: QueueDiscord["cards"] }) {
  if (servers === null) return <p className="text-muted-foreground text-sm">Couldn&apos;t load your Discord servers. Reload the page in a minute.</p>;
  return (
    <div className="space-y-4">
      {servers.map((server) => {
        const postedIn = cards[server.id] ?? null;
        return (
          <Suspense key={server.id} fallback={<Skeleton className="h-16 w-full" />}>
            {/* Starts over when it is posted somewhere else. */}
            <ServerFields key={postedIn} server={server} postedIn={postedIn} showName={servers.length > 1} choices={choices} />
          </Suspense>
        );
      })}
    </div>
  );
}

/** The queue in the streamer's Discord: a message with a Join button, that the bot keeps up to date. */
export function QueueInDiscord({ bot, discord, cards }: QueueDiscord) {
  if (bot === "none") return null;
  return (
    <Card className="gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 className="flex items-center gap-2 text-sm font-medium">
            <PlatformLabel name="Discord" />
          </h2>
          <p className="text-muted-foreground text-sm">Post a message with a Join button. It shows who is next, and who joins there gets a message when it&apos;s their turn.</p>
        </div>
        {bot === "add" && (
          <Button asChild variant="outline" className="h-11 md:h-9">
            <a href={DISCORD_HOME}>Add the bot</a>
          </Button>
        )}
      </div>
      {bot === "ready" && <Servers discord={discord} cards={cards} />}
    </Card>
  );
}

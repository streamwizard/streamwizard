"use client";

import { Alert, AlertDescription, AlertTitle, Badge, Button, Card, cn, Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle, IconButton } from "@repo/ui";
import type { WaitingViewer } from "@repo/supabase/queries/commands/viewer-queue";
import { ArrowUpToLine, CircleAlert, Settings, Users, X } from "lucide-react";
import { type ReactNode, useOptimistic, useState } from "react";
import { FaDiscord } from "react-icons/fa";
import { toast } from "sonner";
import { emptyWholeQueue, moveUpInQueue, nextInQueue, openQueue, takeOutOfQueue } from "@/actions/commands/queue";
import { CommandCards } from "@/components/shared/commands/command-cards";
import { RowMenu } from "@/components/shared/row-menu";
import { useActionTransition } from "@/hooks/use-action-transition";
import { useLiveQueue } from "@/hooks/use-live-queue";
import { shownName } from "@/lib/commands/describe";
import { changeWaiting, waitsText } from "@/lib/commands/queue";
import type { QueuePageData } from "@/server/commands/queue";
import type { QueueDiscord } from "@/server/commands/queue-discord";
import { QueueInDiscord } from "./queue-discord";
import { QueueSettingsWindow } from "./queue-settings";

function Person({ name, gameName, inDiscord }: { name: string; gameName: string | null; inDiscord: boolean }) {
  return (
    <span className="min-w-0 [overflow-wrap:anywhere]">
      {inDiscord && <FaDiscord className="mr-1.5 inline size-3.5 text-[#5865F2]" title="Joined in Discord" role="img" />}
      <span className="text-sm font-medium">{name}</span>
      {gameName && <span className="text-muted-foreground ml-2 text-sm">{gameName}</span>}
    </span>
  );
}

function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="flex items-center gap-2 text-sm font-medium">
        {title}
        {count > 0 && <Badge variant="secondary">{count}</Badge>}
      </h2>
      <Card className="gap-0 overflow-hidden py-0">{children}</Card>
    </section>
  );
}

function WaitingRow({ viewer, onMove, onTakeOut }: { viewer: WaitingViewer; onMove(): void; onTakeOut(): void }) {
  const { name, game_name, games_played, place, discord_user_id } = viewer;
  return (
    <li className="flex items-center gap-3 px-4 py-2">
      <span className="text-muted-foreground w-7 shrink-0 text-sm tabular-nums">{place}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
        <Person name={name} gameName={game_name} inDiscord={discord_user_id !== null} />
        {games_played > 0 && <Badge variant="outline">Played before</Badge>}
      </div>
      <IconButton variant="ghost" label={`Move ${name} to the top`} onClick={onMove} className={cn(place === 1 && "invisible")}>
        <ArrowUpToLine />
      </IconButton>
      <IconButton variant="ghost" label={`Take ${name} out`} onClick={onTakeOut}>
        <X />
      </IconButton>
    </li>
  );
}

/** The Queue tab: who wants to play along, and who is up. */
export function Queue({ fromPage, inDiscord }: { fromPage: QueuePageData; inDiscord: QueueDiscord }) {
  const { queue, waiting, playing, commands } = useLiveQueue(fromPage);
  const [isEditing, setIsEditing] = useState(false);
  const [list, changeList] = useOptimistic(waiting, changeWaiting);
  const [isTurning, startTurn] = useActionTransition();
  const [isBusy, startTransition] = useActionTransition();

  const join = commands.find(({ command }) => command.builtin === "join");
  const joinName = join ? shownName(join.command) : "!join";
  const isOpen = queue.is_open;
  const isInDiscord = Object.keys(inDiscord.cards).length > 0;
  const canJoin = join?.command.enabled === true || isInDiscord;
  const isUnused = waiting.length === 0 && playing.length === 0;

  const run = async (work: Promise<{ error: string | null }>) => {
    const { error } = await work;
    if (error) toast.error(error);
  };
  const changeOne = (id: string, to: "top" | "out") =>
    startTransition(async () => {
      changeList({ id, to });
      await run(to === "top" ? moveUpInQueue(id) : takeOutOfQueue(id));
    });

  return (
    // On a phone the buttons are at the bottom of the screen: room for them under the page.
    <div className="space-y-8 pb-24 md:pb-0">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Queue</h1>
          <p className="text-muted-foreground text-sm">Viewers type {joinName} in your Twitch chat{isInDiscord && ", or press Join in your Discord,"} to play with you.</p>
        </div>
        <div className="flex items-center gap-1">
          <Button variant="outline" className="h-11 md:h-9" onClick={() => setIsEditing(true)}>
            <Settings aria-hidden />
            Settings
          </Button>
          {!isUnused && (
            <RowMenu
              name="the queue"
              remove={{ label: "Empty the queue", title: "Empty the queue?", text: "Everybody goes out, and who played before is forgotten. You can't undo it.", onConfirm: () => startTransition(() => run(emptyWholeQueue())) }}
            />
          )}
        </div>
      </div>

      {isOpen && !canJoin && (
        <Alert>
          <CircleAlert aria-hidden />
          <AlertTitle>Nobody can join</AlertTitle>
          <AlertDescription>{join ? `${joinName} is off. Switch it on below.` : "Something is wrong with your join command. Look at it on the Commands tab."}</AlertDescription>
        </Alert>
      )}

      <Card className="flex-row flex-wrap items-center justify-between gap-4 p-4">
        <div className="flex items-center gap-3">
          <span className={cn("size-2.5 shrink-0 rounded-full", isOpen ? "bg-green-500" : "bg-muted-foreground/40")} aria-hidden />
          <div>
            <h2 className="font-medium">The queue is {isOpen ? "open" : "closed"}</h2>
            <p className="text-muted-foreground text-sm" aria-live="polite">
              {waitsText(list.length)}
              {!isOpen && list.length > 0 && ". Nobody new can join"}
            </p>
          </div>
        </div>
        <div className="bg-background fixed inset-x-0 bottom-0 z-30 flex gap-2 border-t p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:static md:z-auto md:border-0 md:bg-transparent md:p-0">
          <Button variant={isOpen ? "outline" : "default"} className="h-12 flex-1 md:h-10 md:flex-none" disabled={isBusy} onClick={() => startTransition(() => run(openQueue(!isOpen)))}>
            {isOpen ? "Close" : "Open the queue"}
          </Button>
          {(isOpen || list.length > 0) && (
            <Button className="h-12 flex-2 text-base md:h-10 md:flex-none md:px-6" disabled={isTurning || list.length === 0} onClick={() => startTurn(() => run(nextInQueue(queue.round)))}>
              Next {queue.players_per_game}
            </Button>
          )}
        </div>
      </Card>

      {playing.length > 0 && (
        <Section title="Playing now" count={playing.length}>
          <ul className="divide-y" aria-label="Playing now">
            {playing.map((player) => (
              <li key={player.id} className="flex min-h-11 items-center px-4 py-2">
                <Person name={player.name} gameName={player.game_name} inDiscord={player.discord_user_id !== null} />
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Waiting" count={list.length}>
        {list.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Users aria-hidden />
              </EmptyMedia>
              <EmptyTitle>Nobody waits</EmptyTitle>
              <EmptyDescription>{isOpen ? `Tell your chat to type ${joinName}. They show up here by themselves.` : "Open the queue, and who joins shows up here."}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ol className="divide-y" aria-label="Waiting">
            {list.map((viewer) => (
              <WaitingRow key={viewer.id} viewer={viewer} onMove={() => changeOne(viewer.id, "top")} onTakeOut={() => changeOne(viewer.id, "out")} />
            ))}
          </ol>
        )}
      </Section>

      <QueueInDiscord {...inDiscord} />

      <CommandCards commands={commands} label="Commands for the queue" />

      {isEditing && <QueueSettingsWindow settings={queue} join={join} hasDiscord={inDiscord.bot === "ready"} onClose={() => setIsEditing(false)} />}
    </div>
  );
}

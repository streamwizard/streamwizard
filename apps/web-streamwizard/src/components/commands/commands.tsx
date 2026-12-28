"use client";

import { Button, Card, Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@repo/ui";
import { MessageSquareText, Plus } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useState } from "react";
import { type CommandDraft, newDraft, toDraft } from "@/lib/commands/draft";
import { DISCORD_HOME } from "@/lib/discord/tabs";
import type { CommandItem, CommandsPageData } from "@/server/commands/load";
import { BrokenRow, CommandRow, WorkflowRow } from "./command-row";
import { CommandWindow } from "./command-window";
import { PermissionBanner } from "./permission-banner";

type Editing = { id: string | null; draft: CommandDraft };

type CommandsProps = CommandsPageData & {
  /** Opens the window for a new command that starts this workflow. */
  startWith?: string;
};

function List({ children }: { children: ReactNode }) {
  return (
    <Card className="gap-0 overflow-hidden py-0">
      <ul className="divide-y">{children}</ul>
    </Card>
  );
}

/** The Commands page: what the streamer made, the ready-made ones, and the window to change one. */
export function Commands({ startWith, ...props }: CommandsProps) {
  const { own, defaults, broken, workflows, bot, maxSlash } = props;
  const [editing, setEditing] = useState<Editing | null>(startWith ? { id: null, draft: { ...newDraft(), startsWorkflow: true, workflowId: startWith } } : null);
  const isEmpty = own.length + broken.length + workflows.length === 0;
  const tooMany = [...own, ...defaults].filter(({ noSlash }) => noSlash === "full").length;

  const close = () => {
    setEditing(null);
    // Loading the page again doesn't open the window again.
    if (startWith) window.history.replaceState(null, "", window.location.pathname);
  };
  const make = () => setEditing({ id: null, draft: newDraft() });
  const rowOf = (item: CommandItem) => (
    <CommandRow
      key={item.id ?? item.command.builtin}
      item={item}
      hasDiscord={bot === "ready"}
      values={props.values}
      onEdit={(turnOn) => setEditing({ id: item.id, draft: { ...toDraft(item.command, item.workflow), enabled: turnOn || item.command.enabled } })}
    />
  );

  return (
    <div className="mx-auto w-full max-w-7xl space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Commands</h1>
          <p className="text-muted-foreground text-sm">
            {bot === "none" ? "Your viewers type !something, and the bot answers or starts a workflow." : "Write a command once. It works in your Twitch chat and in your Discord."}
          </p>
          {bot === "add" && (
            <p className="text-sm">
              The Discord bot isn&apos;t in your server yet.{" "}
              <Link href={DISCORD_HOME} className="underline underline-offset-4">
                Add the bot
              </Link>
            </p>
          )}
        </div>
        <Button className="h-11 md:h-9" onClick={make}>
          <Plus aria-hidden />
          New command
        </Button>
      </div>

      <PermissionBanner items={[...own, ...defaults]} allowed={{ granted: props.granted, hasDiscord: bot === "ready" }} />

      {tooMany > 0 && (
        <p className="text-sm">
          Your plan has {maxSlash} commands with a / in Discord. The {tooMany === 1 ? "one" : tooMany} that didn&apos;t fit still {tooMany === 1 ? "works" : "work"} with a !.
        </p>
      )}

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Your commands</h2>
        {isEmpty ? (
          <Card className="py-0">
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <MessageSquareText aria-hidden />
                </EmptyMedia>
                <EmptyTitle>No commands of your own yet</EmptyTitle>
                <EmptyDescription>Make one for what chat keeps asking, like your settings or your schedule.</EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button variant="outline" className="h-11 md:h-9" onClick={make}>
                  Make your first command
                </Button>
              </EmptyContent>
            </Empty>
          </Card>
        ) : (
          <List>
            {own.map(rowOf)}
            {broken.map((command) => (
              <BrokenRow key={command.id} {...command} />
            ))}
            {workflows.map((workflow) => (
              <WorkflowRow key={`${workflow.workflowId}-${workflow.platform}`} {...workflow} />
            ))}
          </List>
        )}
      </section>

      <section className="space-y-3">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold">Ready-made</h2>
          <p className="text-muted-foreground text-sm">Switch on what you need. Does another bot answer it already? Leave it off here.</p>
        </div>
        <List>{defaults.map(rowOf)}</List>
      </section>

      {editing && <CommandWindow {...editing} bot={bot} discord={props.discord} values={props.values} granted={props.granted} startable={props.startable} onClose={close} />}
    </div>
  );
}

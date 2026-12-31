"use client";

import { Button, Card, Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@repo/ui";
import { MessageSquareText, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { makeReadyMade } from "@/actions/commands/ready-made";
import { CommandWindow } from "@/components/shared/commands/command-window";
import { PermissionBanner } from "@/components/shared/commands/permission-banner";
import { useActionTransition } from "@/hooks/use-action-transition";
import { type CommandDraft, newDraft, toDraft } from "@/lib/commands/draft";
import { DISCORD_HOME } from "@/lib/discord/pages";
import { browserTimeZone } from "@/lib/workflows/time-zone";
import type { CommandItem, CommandsPageData } from "@/server/commands/load";
import { BrokenRow, CommandRow, WorkflowRow } from "./command-row";

type Editing = { id: string | null; updatedAt: string | null; draft: CommandDraft };

function List({ children }: { children: ReactNode }) {
  return (
    <Card className="gap-0 overflow-hidden py-0">
      <ul className="divide-y">{children}</ul>
    </Card>
  );
}

/** The Commands page: what the streamer made, the ready-made ones, and the window to change one. */
export function Commands(props: CommandsPageData) {
  const { own, defaults, broken, workflows, bot, maxSlash } = props;
  const router = useRouter();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [, startTransition] = useActionTransition();
  const isEmpty = own.length + broken.length + workflows.length === 0;
  const tooMany = [...own, ...defaults].filter(({ noSlash }) => noSlash === "full").length;

  /** What one of these does is in its workflow. One that was never on gets it now, switched off. */
  const openReadyMade = ({ command, readyMade }: CommandItem) =>
    startTransition(async () => {
      const { error, workflowId } =
        command.workflowId || !readyMade
          ? { error: null, workflowId: command.workflowId }
          : await makeReadyMade({ id: readyMade.id, enabled: false, timeZone: browserTimeZone() });
      if (error) toast.error(error, { duration: 10_000 });
      else router.push(`/dashboard/workflows/${workflowId}`);
    });

  const make = () => setEditing({ id: null, updatedAt: null, draft: newDraft() });
  const rowOf = (item: CommandItem) => (
    <CommandRow
      key={item.readyMade?.id ?? item.command.builtin ?? item.id}
      item={item}
      hasDiscord={bot === "ready"}
      values={props.values}
      onEdit={(turnOn) =>
        item.readyMade ? openReadyMade(item) : setEditing({ id: item.id, updatedAt: item.updatedAt, draft: { ...toDraft(item.command, item.workflow), enabled: turnOn || item.command.enabled } })
      }
    />
  );

  return (
    <div className="space-y-8">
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

      <PermissionBanner items={[...own, ...defaults]} allowed={{ granted: props.granted, hasDiscord: bot === "ready" }} next="/dashboard/commands" />

      {tooMany > 0 && (
        <p className="text-sm">
          Your plan has room for {maxSlash} commands in Discord. {tooMany} {tooMany === 1 ? "doesn't" : "don't"} fit, so {tooMany === 1 ? "it doesn't" : "they don't"} work there.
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
          <p className="text-muted-foreground text-sm">Switch on what you need, and edit it to change what it does. Does another bot answer it already? Leave it off here.</p>
        </div>
        <List>{defaults.map(rowOf)}</List>
      </section>

      {editing && <CommandWindow {...editing} bot={bot} discord={props.discord} values={props.values} granted={props.granted} startable={props.startable} onClose={() => setEditing(null)} />}
    </div>
  );
}

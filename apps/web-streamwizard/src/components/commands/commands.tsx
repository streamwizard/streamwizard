"use client";

import { Button, Card, Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@repo/ui";
import { MessageSquareText, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { makeReadyMade } from "@/actions/commands/ready-made";
import { CommandWindow } from "@/components/shared/commands/command-window";
import { PermissionBanner } from "@/components/shared/commands/permission-banner";
import { FilterSelect, NothingFound, SearchField } from "@/components/shared/table/filters";
import { useActionTransition } from "@/hooks/use-action-transition";
import { type CommandDraft, newDraft, toDraft } from "@/lib/commands/draft";
import { type CommandFilter, findEntries, tableEntries, takenNames } from "@/lib/commands/table";
import { DISCORD_HOME } from "@/lib/discord/pages";
import { browserTimeZone } from "@/lib/workflows/time-zone";
import type { CommandItem, CommandsPageData } from "@/server/commands/load";
import { BasicsDialog } from "./basics-dialog";
import { CommandsTable } from "./commands-table";
import { TemplatesDialog } from "./templates-dialog";

type OpenWindow = { kind: "edit"; id: string | null; updatedAt: string | null; draft: CommandDraft } | { kind: "templates" } | { kind: "basics" };

const FILTERS: Record<CommandFilter, string> = { all: "All commands", messages: "Messages", workflows: "Workflows", "ready-made": "Ready-made" };
/** With fewer than this, everything is on screen already. */
const SEARCH_FROM = 6;

/** The Commands page: every command chat can use in one table, and the windows to add or change one. */
export function Commands(props: CommandsPageData) {
  const { added, templates, broken, workflows, unnamed, bot, maxSlash } = props;
  const router = useRouter();
  const [open, setOpen] = useState<OpenWindow | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<CommandFilter>("all");
  const [, startTransition] = useActionTransition();
  const entries = useMemo(() => tableEntries({ added, workflows, broken, unnamed }), [added, workflows, broken, unnamed]);
  const canSearch = entries.length >= SEARCH_FROM;
  const found = canSearch ? findEntries(entries, search, filter) : entries;
  const isEmpty = entries.length === 0;
  const tooMany = added.filter(({ noSlash }) => noSlash === "full").length;

  const close = () => setOpen(null);
  const make = (draft = newDraft()) => setOpen({ kind: "edit", id: null, updatedAt: null, draft });
  const nameWorkflow = (workflowId: string) => make({ ...newDraft(), startsWorkflow: true, workflowId });
  const edit = ({ id, updatedAt, command, workflow, readyMade }: CommandItem, turnOn: boolean) => {
    if (!readyMade) return setOpen({ kind: "edit", id, updatedAt, draft: { ...toDraft(command, workflow), enabled: turnOn || command.enabled } });
    // Its workflow is gone, or something else starts it now. This puts it back.
    startTransition(async () => {
      const { error, workflowId } = await makeReadyMade({ id: readyMade.id, enabled: false, timeZone: browserTimeZone() });
      if (error) toast.error(error, { duration: 10_000 });
      else router.push(`/dashboard/workflows/${workflowId}`);
    });
  };
  const showAll = () => {
    setSearch("");
    setFilter("all");
  };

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
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          {!isEmpty && (
            <Button variant="outline" className="h-11 grow gap-1 md:h-9" aria-label="Ready-made commands" onClick={() => setOpen({ kind: "templates" })}>
              Ready-made<span className="hidden sm:inline"> commands</span>
            </Button>
          )}
          <Button variant={isEmpty ? "outline" : "default"} className="h-11 grow md:h-9" onClick={() => make()}>
            <Plus aria-hidden />
            New command
          </Button>
        </div>
      </div>

      <PermissionBanner items={added} allowed={{ granted: props.granted, hasDiscord: bot === "ready" }} next="/dashboard/commands" />

      {tooMany > 0 && (
        <p className="text-sm">
          Your plan has room for {maxSlash} commands in Discord. {tooMany} {tooMany === 1 ? "doesn't" : "don't"} fit, so {tooMany === 1 ? "it doesn't" : "they don't"} work there.
        </p>
      )}

      {isEmpty ? (
        <Card className="py-0">
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <MessageSquareText aria-hidden />
              </EmptyMedia>
              <EmptyTitle>No commands yet</EmptyTitle>
              <EmptyDescription>Start with the ones most channels have, or make your own.</EmptyDescription>
            </EmptyHeader>
            <EmptyContent className="flex-row flex-wrap justify-center gap-2">
              <Button className="h-11 md:h-9" onClick={() => setOpen({ kind: "basics" })}>
                Add the basics
              </Button>
              <Button variant="outline" className="h-11 md:h-9" onClick={() => setOpen({ kind: "templates" })}>
                See all ready-made ones
              </Button>
            </EmptyContent>
          </Empty>
        </Card>
      ) : (
        <div className="space-y-3">
          {canSearch && (
            <div className="flex flex-wrap gap-2">
              <SearchField label="Search your commands" value={search} onChange={setSearch} />
              <FilterSelect label="Which commands to show" options={FILTERS} value={filter} onChange={setFilter} />
            </div>
          )}
          {found.length > 0 ? (
            <CommandsTable entries={found} hasDiscord={bot === "ready"} values={props.values} onEdit={edit} onName={nameWorkflow} />
          ) : (
            <Card className="py-0">
              <NothingFound what="command" onShowAll={showAll} />
            </Card>
          )}
        </div>
      )}

      {open?.kind === "templates" && <TemplatesDialog templates={templates} hasDiscord={bot === "ready"} taken={takenNames(entries)} onWrite={(template) => edit(template, true)} onClose={close} />}
      {open?.kind === "basics" && <BasicsDialog templates={templates.filter(({ isBasic }) => isBasic)} onClose={close} />}
      {open?.kind === "edit" && (
        <CommandWindow id={open.id} updatedAt={open.updatedAt} draft={open.draft} bot={bot} discord={props.discord} values={props.values} granted={props.granted} startable={props.startable} onClose={close} />
      )}
    </div>
  );
}

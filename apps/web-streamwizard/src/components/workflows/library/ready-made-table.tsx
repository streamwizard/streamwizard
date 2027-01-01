"use client";

import { Button, Spinner, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@repo/ui";
import Link from "next/link";
import { useState } from "react";
import { ALL_TYPES, NothingFound, SearchField, TypeFilter } from "@/components/shared/table/filters";
import { TemplateChannelDialog } from "@/components/shared/workflows/template-channel-dialog";
import { usePickTemplate } from "@/hooks/workflows/use-pick-template";
import { DISCORD_HOME } from "@/lib/discord/pages";
import { findReadyMade, type ReadyMadeWorkflow, typesIn } from "@/lib/workflows/table";
import type { CommandsPageData } from "@/server/commands/load";
import { StartLabel } from "./start-label";

type ReadyMadeTableProps = { workflows: ReadyMadeWorkflow[]; bot: CommandsPageData["bot"]; atLimit: boolean };

/** The workflows StreamWizard made. "Use" makes one and opens it. */
export function ReadyMadeTable({ workflows, bot, atLimit }: ReadyMadeTableProps) {
  const { creating, pick, channelDialog } = usePickTemplate();
  const [search, setSearch] = useState("");
  const [type, setType] = useState(ALL_TYPES);
  const rows = findReadyMade(workflows, search, type === ALL_TYPES ? null : type);
  const showAll = () => {
    setSearch("");
    setType(ALL_TYPES);
  };

  return (
    <>
      <div className="flex gap-2 px-4 sm:px-6">
        <SearchField label="Search the ready-made workflows" value={search} onChange={setSearch} />
        <TypeFilter types={typesIn(workflows.map((workflow) => workflow.type))} value={type} onChange={setType} />
      </div>
      {atLimit && <p className="text-muted-foreground px-4 text-sm sm:px-6">Your list is full. Delete a workflow to make room for a new one.</p>}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto border-t">
        {rows.length > 0 ? (
          <div className="@container">
            <Table className="block @3xl:table">
              <TableHeader className="hidden @3xl:table-header-group [&_th]:text-muted-foreground">
                <TableRow className="hover:bg-transparent">
                  <TableHead className="pl-6">Workflow</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead className="w-full">What it does</TableHead>
                  <TableHead>
                    <span className="sr-only">Use</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="block @3xl:table-row-group">
                {rows.map((workflow) => {
                  const start = <StartLabel icon={workflow.icon} type={workflow.type ?? ""} />;
                  const needsBot = workflow.needsBot && bot !== "ready";
                  return (
                    <TableRow key={workflow.slug} className="grid grid-cols-[minmax(0,1fr)_auto] items-center py-2 @3xl:table-row">
                      <TableCell className="py-0 pl-4 font-medium whitespace-normal @3xl:h-13 @3xl:min-w-56 @3xl:pl-6">{workflow.name}</TableCell>
                      <TableCell className="text-muted-foreground hidden @3xl:table-cell">{start}</TableCell>
                      <TableCell className="col-start-1 py-0 pl-4 whitespace-normal @3xl:pl-2">
                        <div className="text-muted-foreground @3xl:text-foreground">{workflow.description}</div>
                        {needsBot && bot === "none" && <p className="text-muted-foreground">Needs the Discord bot, which is invite only for now.</p>}
                        <div className="text-muted-foreground mt-1.5 text-xs @3xl:hidden [&_svg]:size-3.5">{start}</div>
                      </TableCell>
                      <TableCell className="col-start-2 row-span-2 row-start-1 py-0 pr-4 text-right @3xl:pr-6">
                        {needsBot && bot === "add" ? (
                          <Button asChild variant="outline" size="sm" className="h-11 md:h-8">
                            <Link href={DISCORD_HOME}>Add the bot</Link>
                          </Button>
                        ) : (
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-11 min-w-16 md:h-8"
                            aria-label={`Use ${workflow.name}`}
                            disabled={atLimit || needsBot || creating !== null}
                            onClick={() => pick({ ...workflow, build: undefined })}
                          >
                            {creating === workflow.slug ? <Spinner /> : "Use"}
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        ) : (
          <NothingFound what="workflow" onShowAll={showAll} />
        )}
      </div>
      <TemplateChannelDialog {...channelDialog} />
    </>
  );
}

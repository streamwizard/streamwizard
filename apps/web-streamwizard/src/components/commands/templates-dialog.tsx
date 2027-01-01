"use client";

import { Badge, Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle, Spinner, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tabs, TabsContent, TabsList, TabsTrigger } from "@repo/ui";
import { Check, Users } from "lucide-react";
import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { FilterSelect, NothingFound, SearchField } from "@/components/shared/table/filters";
import { useAddReadyMade } from "@/hooks/commands/use-add-ready-made";
import { commandType, platformsText, shownName, whoText } from "@/lib/commands/describe";
import { worksAsIs } from "@/lib/commands/draft";
import { findTemplates, NO_TEMPLATE_FILTERS, type TemplateFilters, templateGroups, templateText } from "@/lib/commands/templates";
import type { CommandTemplate } from "@/server/commands/load";
import { TypeLabel } from "./type-label";

const TYPES: Record<TemplateFilters["type"], string> = { all: "All types", Message: "Messages", Workflow: "Workflows" };
const WHO: Record<TemplateFilters["who"], string> = { all: "All users", everyone: "For everyone", mods: "For mods" };

type TemplateRowProps = { name: string; template: CommandTemplate; hasDiscord: boolean; children: ReactNode };

/** On a phone the type and the rest are one line under what it does, and the other columns are gone. `children`: the button, or why there is none. */
function TemplateRow({ name, template, hasDiscord, children }: TemplateRowProps) {
  const { command } = template;
  const type = commandType(command);
  const who = whoText(command, hasDiscord);
  const platforms = platformsText(command.onTwitch, hasDiscord && command.onDiscord);
  const cell = "text-muted-foreground hidden @3xl:table-cell";
  return (
    <TableRow className="grid grid-cols-[minmax(0,1fr)_auto] items-center py-2 @3xl:table-row">
      <TableCell className="py-0 pl-4 font-medium @3xl:h-13 @3xl:pl-6">{name}</TableCell>
      <TableCell className={cell}>
        <TypeLabel type={type} />
      </TableCell>
      <TableCell className="col-start-1 py-0 pl-4 whitespace-normal @3xl:pl-2">
        <div className="text-muted-foreground @3xl:text-foreground">{templateText(template)}</div>
        <div className="text-muted-foreground mt-1.5 flex flex-wrap items-center gap-x-4 text-xs @3xl:hidden [&_svg]:size-3.5">
          <TypeLabel type={type} />
          <span>{platforms}</span>
          {who !== "Everyone" && <span>{who}</span>}
        </div>
      </TableCell>
      <TableCell className={cell}>{who}</TableCell>
      {hasDiscord && <TableCell className={cell}>{platforms}</TableCell>}
      <TableCell className="col-start-2 row-span-2 row-start-1 py-0 pr-4 text-right @3xl:pr-6">{children}</TableCell>
    </TableRow>
  );
}

type TemplatesDialogProps = {
  templates: CommandTemplate[];
  hasDiscord: boolean;
  /** Names that are in use, like of a !discord the streamer wrote. */
  taken: ReadonlySet<string>;
  /** For one that first needs the streamer's own text, like !socials. */
  onWrite(template: CommandTemplate): void;
  onClose(): void;
};

/** The ready-made commands to pick from. It stays open, so more than one can be added. */
export function TemplatesDialog({ templates, hasDiscord, taken, onWrite, onClose }: TemplatesDialogProps) {
  const router = useRouter();
  const { adding, add } = useAddReadyMade();
  const [filters, setFilters] = useState(NO_TEMPLATE_FILTERS);
  const change = (part: Partial<TemplateFilters>) => setFilters((now) => ({ ...now, ...part }));
  const rows = findTemplates(templateGroups(templates).flatMap(({ items }) => items), filters, hasDiscord);

  const press = (template: CommandTemplate) => {
    if (!worksAsIs(template.command)) return onWrite(template);
    add([template], ([failed]) => {
      if (!failed) return;
      const { error, workflowId } = failed;
      const action = workflowId ? { label: "Open workflow", onClick: () => router.push(`/dashboard/workflows/${workflowId}`) } : undefined;
      toast.error(error, { duration: 10_000, action });
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex h-dvh max-w-none flex-col gap-4 overflow-hidden rounded-none border-0 p-0 sm:h-[min(85dvh,52rem)] sm:max-w-5xl sm:rounded-lg sm:border">
        <DialogHeader className="px-4 pt-4 pr-12 text-left sm:px-6 sm:pt-6">
          <DialogTitle>Ready-made commands</DialogTitle>
          <DialogDescription>Add one and it works right away. A message is a text you can change. A workflow has steps you can change.</DialogDescription>
        </DialogHeader>
        <Tabs defaultValue="prebuilt" className="min-h-0 flex-1 gap-4">
          <TabsList className="mx-4 h-11 w-auto sm:mx-6 sm:w-fit md:h-9">
            <TabsTrigger value="prebuilt">Pre-built</TabsTrigger>
            <TabsTrigger value="community">Community</TabsTrigger>
          </TabsList>
          <TabsContent value="prebuilt" className="flex min-h-0 flex-col gap-4">
            <div className="grid grid-cols-2 gap-2 px-4 *:w-full *:first:col-span-2 sm:flex sm:px-6 sm:*:data-[slot=select-trigger]:w-fit">
              <SearchField label="Search the ready-made commands" value={filters.search} onChange={(search) => change({ search })} />
              <FilterSelect label="Which type to show" options={TYPES} value={filters.type} onChange={(type) => change({ type })} />
              <FilterSelect label="Who can use it" options={WHO} value={filters.who} onChange={(who) => change({ who })} />
            </div>
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto border-t">
              {rows.length > 0 ? (
                <div className="@container">
                  <Table className="block @3xl:table">
                    <TableHeader className="hidden @3xl:table-header-group [&_th]:text-muted-foreground">
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="pl-6">Command</TableHead>
                        <TableHead>Type</TableHead>
                        <TableHead className="w-full">What it does</TableHead>
                        <TableHead>Who</TableHead>
                        {hasDiscord && <TableHead>Works in</TableHead>}
                        <TableHead>
                          <span className="sr-only">Add</span>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody className="block @3xl:table-row-group">
                      {rows.map((template) => {
                        const name = shownName(template.command);
                        return (
                          <TemplateRow key={name} name={name} template={template} hasDiscord={hasDiscord}>
                            {template.id !== null ? (
                              <Badge variant="secondary">
                                <Check aria-hidden />
                                Added
                              </Badge>
                            ) : taken.has(name) ? (
                              <Badge variant="outline">Name in use</Badge>
                            ) : (
                              <Button variant="outline" size="sm" className="h-11 min-w-16 md:h-8" aria-label={`Add ${name}`} disabled={adding !== null} onClick={() => press(template)}>
                                {adding === name ? <Spinner /> : "Add"}
                              </Button>
                            )}
                          </TemplateRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              ) : (
                <NothingFound what="command" onShowAll={() => setFilters(NO_TEMPLATE_FILTERS)} />
              )}
            </div>
          </TabsContent>
          <TabsContent value="community" className="flex min-h-0 overflow-y-auto border-t">
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Users aria-hidden />
                </EmptyMedia>
                <EmptyTitle>No community commands yet</EmptyTitle>
                <EmptyDescription>Commands other streamers share will show up here.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

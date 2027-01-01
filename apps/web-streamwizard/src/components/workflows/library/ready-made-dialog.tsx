"use client";

import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger, Tabs, TabsContent, TabsList, TabsTrigger } from "@repo/ui";
import { type ComponentProps, useState } from "react";
import { LibraryTab } from "./library-tab";
import { ReadyMadeTable } from "./ready-made-table";

type ReadyMadeDialogProps = ComponentProps<typeof ReadyMadeTable> & {
  /** Open from the start in the library, on this workflow or ("") on the list. Null: closed. */
  libraryStartsOn: string | null;
};

/** Workflows to start from, in a window over the overview: the ones StreamWizard made, and what other streamers shared. */
export function ReadyMadeDialog({ libraryStartsOn, ...table }: ReadyMadeDialogProps) {
  const [startsOn, setStartsOn] = useState(libraryStartsOn);
  const [open, setOpen] = useState(startsOn !== null);

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next) return;
    setStartsOn(null);
    // A link that opened the window did its job: a refresh shouldn't open it again.
    if (window.location.search) window.history.replaceState(null, "", window.location.pathname);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button variant="outline" className="h-11 grow gap-1 md:h-9" aria-label="Ready-made workflows">
          Ready-made<span className="hidden sm:inline"> workflows</span>
        </Button>
      </DialogTrigger>
      {/* One height for every tab, so the window doesn't jump. A phone gets all of the screen. */}
      <DialogContent className="flex h-dvh max-w-none flex-col gap-4 overflow-hidden rounded-none border-0 p-0 sm:h-[min(85dvh,52rem)] sm:max-w-5xl sm:rounded-lg sm:border">
        <DialogHeader className="px-4 pt-4 pr-12 text-left sm:px-6 sm:pt-6">
          <DialogTitle>Ready-made workflows</DialogTitle>
          <DialogDescription>Pick one and it opens, so you can check it. It does nothing until you switch it on.</DialogDescription>
        </DialogHeader>
        <Tabs defaultValue={startsOn === null ? "prebuilt" : "community"} className="min-h-0 flex-1 gap-4">
          <TabsList className="mx-4 h-11 w-auto sm:mx-6 sm:w-fit md:h-9">
            <TabsTrigger value="prebuilt">Pre-built</TabsTrigger>
            <TabsTrigger value="community">Community</TabsTrigger>
          </TabsList>
          <TabsContent value="prebuilt" className="flex min-h-0 flex-col gap-4">
            <ReadyMadeTable {...table} />
          </TabsContent>
          <TabsContent value="community" className="flex min-h-0 flex-col gap-4">
            <LibraryTab startsOn={startsOn || null} atLimit={table.atLimit} />
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

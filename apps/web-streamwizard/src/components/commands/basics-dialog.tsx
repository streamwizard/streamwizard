"use client";

import { Button, Checkbox, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Label, Spinner } from "@repo/ui";
import { useId, useState } from "react";
import { toast } from "sonner";
import { useAddReadyMade } from "@/hooks/commands/use-add-ready-made";
import { shownName } from "@/lib/commands/describe";
import { templateGroups, templateText } from "@/lib/commands/templates";
import type { CommandTemplate } from "@/server/commands/load";

/** The commands most channels have, all ticked: one press adds them. */
export function BasicsDialog({ templates, onClose }: { templates: CommandTemplate[]; onClose(): void }) {
  const id = useId();
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const { adding, add } = useAddReadyMade();
  const picked = templates.filter(({ command }) => !skipped.has(shownName(command)));

  const tick = (name: string, on: boolean) =>
    setSkipped((now) => {
      const next = new Set(now);
      if (on) next.delete(name);
      else next.add(name);
      return next;
    });
  const addAll = () =>
    add(picked, (failed) => {
      for (const { name, error } of failed) toast.error(`${name} isn't on`, { description: error, duration: 10_000 });
      onClose();
    });

  return (
    // Closing halfway would hide what is still being added.
    <Dialog open onOpenChange={(open) => !open && adding === null && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add the basics</DialogTitle>
          <DialogDescription>Does another bot answer one already? Untick it.</DialogDescription>
        </DialogHeader>
        {templateGroups(templates).map(({ title, items }) => (
          <section key={title} className="space-y-1">
            <h3 className="text-sm font-semibold">{title}</h3>
            <ul className="divide-y">
              {items.map((template) => {
                const name = shownName(template.command);
                return (
                  <li key={name}>
                    <Label htmlFor={`${id}-${name}`} className="flex min-h-11 items-center gap-3 py-2 font-normal">
                      <Checkbox id={`${id}-${name}`} checked={!skipped.has(name)} disabled={adding !== null} onCheckedChange={(on) => tick(name, on === true)} />
                      <span className="leading-snug">
                        <span className="font-medium">{name}</span> <span className="text-muted-foreground">{templateText(template)}</span>
                      </span>
                    </Label>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        <DialogFooter>
          <Button variant="ghost" className="h-11 md:h-9" disabled={adding !== null} onClick={onClose}>
            Cancel
          </Button>
          <Button className="h-11 min-w-40 md:h-9" disabled={picked.length === 0 || adding !== null} onClick={addAll}>
            {adding !== null ? (
              <>
                <Spinner />
                Adding {adding}
              </>
            ) : (
              `Add ${picked.length} ${picked.length === 1 ? "command" : "commands"}`
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

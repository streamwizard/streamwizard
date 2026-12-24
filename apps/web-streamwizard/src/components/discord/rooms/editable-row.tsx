"use client";

import { type ReactNode, useId, useState } from "react";
import { Plus } from "lucide-react";
import { Button, Card } from "@repo/ui";
import { ProblemList } from "@/components/discord/parts/problem-list";

interface EditableRowProps {
  title: ReactNode;
  /** One line under the name. */
  detail: ReactNode;
  problems?: readonly string[];
  children: ReactNode;
}

/** One thing in a list, with its form underneath. Closing it only hides the form, so what is typed stays. */
export function EditableRow({ title, detail, problems = [], children }: EditableRowProps) {
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false);
  const formId = useId();
  const titleId = useId();
  const buttonId = useId();

  return (
    <Card className="gap-3 p-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 id={titleId} className="text-sm font-medium break-words">{title}</h3>
          <div className="text-muted-foreground text-sm break-words">{detail}</div>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-11 shrink-0 md:h-8"
          aria-expanded={open}
          aria-controls={opened ? formId : undefined}
          id={buttonId}
          aria-labelledby={`${buttonId} ${titleId}`}
          onClick={() => {
            setOpen(!open);
            setOpened(true);
          }}
        >
          {open ? "Close" : "Edit"}
        </Button>
      </div>
      <ProblemList problems={problems} />
      {opened && (
        <div id={formId} hidden={!open} className="border-t pt-4">
          {children}
        </div>
      )}
    </Card>
  );
}

interface AddRowProps {
  label: string;
  /** The plan allows no more. The heading of the list says so. */
  full: boolean;
  /** Without anything in the list the form is there at once. */
  startOpen?: boolean;
  /** The form of a new one. `close` is for after the save, and for Cancel. */
  children(close: () => void): ReactNode;
}

export function AddRow({ label, full, startOpen = false, children }: AddRowProps) {
  const [open, setOpen] = useState(startOpen);
  if (full) return null;
  if (open) return <Card className="gap-3 p-4">{children(() => setOpen(false))}</Card>;
  return (
    <Button type="button" variant="outline" className="h-11 md:h-9" onClick={() => setOpen(true)}>
      <Plus aria-hidden />
      {label}
    </Button>
  );
}

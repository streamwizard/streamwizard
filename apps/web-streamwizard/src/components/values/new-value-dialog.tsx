"use client";

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldTitle,
  RadioGroup,
  RadioGroupItem,
} from "@repo/ui";
import { valueName } from "@repo/workflows/catalog/state";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";
import { NewValueForm } from "@/components/shared/values/new-value-form";

type Scope = "channel" | "viewer";

const SCOPES: readonly { value: Scope; title: string; text: string }[] = [
  { value: "channel", title: "One for my channel", text: "Like a death counter or a goal." },
  { value: "viewer", title: "One for each viewer", text: "Like points. Everyone has their own." },
];

/** The page's main button: makes a value, then says what to do with it, because a new value does nothing by itself. */
export function NewValueDialog({ viewerFull }: { viewerFull: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button className="h-11 md:h-9" onClick={() => setOpen(true)}>
        <Plus aria-hidden />
        New value
      </Button>
      <DialogContent>
        {/* Mounted with the dialog, so it starts empty each time. */}
        <NewValue viewerFull={viewerFull} onDone={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

function NewValue({ viewerFull, onDone }: { viewerFull: boolean; onDone(): void }) {
  const id = useId();
  const [scope, setScope] = useState<Scope>("channel");
  const [made, setMade] = useState<string | null>(null);

  if (made !== null) {
    return (
      <>
        <DialogHeader>
          <DialogTitle className="pr-6 leading-snug [overflow-wrap:anywhere]">{valueName(made)} is ready</DialogTitle>
          <DialogDescription>
            Now let a workflow change it. Add the step {scope === "channel" ? "“Update a value”" : "“Update a viewer's value”"} and pick {valueName(made)}.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" className="h-11 md:h-9" onClick={onDone}>
            Later
          </Button>
          <Button asChild className="h-11 md:h-9">
            <Link href="/dashboard/workflows">Go to workflows</Link>
          </Button>
        </DialogFooter>
      </>
    );
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>New value</DialogTitle>
        <DialogDescription>StreamWizard keeps it for you, also after your stream.</DialogDescription>
      </DialogHeader>
      <RadioGroup value={scope} onValueChange={(next) => setScope(next as Scope)} aria-label="Who is it for?" className="gap-2 sm:grid-cols-2">
        {SCOPES.map(({ value, title, text }) => (
          <FieldLabel key={value} htmlFor={`${id}-${value}`}>
            <Field orientation="horizontal" data-disabled={value === "viewer" && viewerFull}>
              <FieldContent>
                <FieldTitle>{title}</FieldTitle>
                <FieldDescription>{value === "viewer" && viewerFull ? "You have 20, the most you can have. Delete one first." : text}</FieldDescription>
              </FieldContent>
              <RadioGroupItem value={value} id={`${id}-${value}`} disabled={value === "viewer" && viewerFull} />
            </Field>
          </FieldLabel>
        ))}
      </RadioGroup>
      <NewValueForm id={`${id}-name`} scope={scope} onCreated={(key, kind) => (kind ? setMade(key) : onDone())} />
    </>
  );
}

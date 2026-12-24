"use client";

import { useId } from "react";
import { Button, Input, Label } from "@repo/ui";
import type { NodeKind } from "@/components/shared/nodes/node-kind";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/shared/responsive-dialog";

interface NodeFormDialogProps<Form> {
  open: boolean;
  onClose: () => void;
  title: string;
  description: string;
  kind: Pick<NodeKind<never, Form>, "schema" | "namePlaceholder" | "Fields">;
  form: Form;
  setForm: (form: Form) => void;
  submitLabel: string;
  pendingLabel: string;
  pending: boolean;
  onSubmit: () => void;
}

/** The form behind "Add node" and "Edit": the name, plus the fields of this kind of node. */
export function NodeFormDialog<Form extends { name: string }>({
  open,
  onClose,
  title,
  description,
  kind,
  form,
  setForm,
  submitLabel,
  pendingLabel,
  pending,
  onSubmit,
}: NodeFormDialogProps<Form>) {
  const nameId = useId();
  const checked = kind.schema.safeParse(form);
  const nameError = form.name.length > 0 ? checked.error?.issues.find((issue) => issue.path[0] === "name")?.message : undefined;

  return (
    <ResponsiveDialog open={open} onOpenChange={(next) => !next && onClose()}>
      <ResponsiveDialogContent>
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>{title}</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>{description}</ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <div className="grid gap-4">
          <div className="space-y-2">
            <Label htmlFor={nameId}>Name (this becomes the node&apos;s hostname)</Label>
            <Input
              id={nameId}
              placeholder={kind.namePlaceholder}
              autoCapitalize="none"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
            {nameError && <p className="text-xs text-destructive">{nameError}</p>}
          </div>
          <kind.Fields form={form} setForm={setForm} />
        </div>
        <ResponsiveDialogFooter>
          <Button onClick={onSubmit} disabled={pending || !checked.success}>
            {pending ? pendingLabel : submitLabel}
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

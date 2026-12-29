"use client";

import { useId, useState, type FormEvent } from "react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Spinner,
} from "@repo/ui";
import { useActionTransition } from "@/hooks/use-action-transition";

interface NameDialogProps {
  title: string;
  description: string;
  initial?: string;
  action: string;
  /** Answers with the sentence to show under the field, or null when it worked. */
  onSave: (name: string) => Promise<string | null>;
  onClose: () => void;
}

/** Asks for the name of a folder or a file. */
export function NameDialog({ title, description, initial = "", action, onSave, onClose }: NameDialogProps) {
  const id = useId();
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useActionTransition();

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim() === initial && initial) return onClose();
    startSaving(async () => {
      const problem = await onSave(name);
      if (problem) setError(problem);
      else onClose();
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form onSubmit={save} className="space-y-4">
          <DialogHeader>
            <DialogTitle className="[overflow-wrap:anywhere]">{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor={id}>Name</Label>
            <Input
              id={id}
              value={name}
              autoFocus
              autoComplete="off"
              className="h-11 md:h-9"
              aria-invalid={error !== null}
              aria-describedby={error ? `${id}-error` : undefined}
              onFocus={(event) => event.target.select()}
              onChange={(event) => {
                setName(event.target.value);
                setError(null);
              }}
            />
            {error && (
              <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" className="h-11 md:h-9" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className="h-11 md:h-9" disabled={saving || !name.trim()}>
              {saving && <Spinner aria-hidden />}
              {action}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

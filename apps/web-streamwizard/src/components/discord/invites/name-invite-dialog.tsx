"use client";

import { type FormEvent, useId, useState } from "react";
import { toast } from "sonner";
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, Label } from "@repo/ui";
import { nameDiscordInvite } from "@/actions/discord/invites";
import { useActionTransition } from "@/hooks/use-action-transition";
import { shortInviteUrl } from "@/lib/discord/invites/overview";
import { INVITE_NAME_MAX } from "@/schemas/discord/invites";

interface NameInviteDialogProps {
  guildId: string;
  code: string;
  name: string | null;
  open: boolean;
  onOpenChange(open: boolean): void;
}

/** Gives a link a name of its own, or takes it away. */
export function NameInviteDialog({ open, onOpenChange, ...link }: NameInviteDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle data-record="true">Name this link</DialogTitle>
          <DialogDescription>
            Say where you shared {shortInviteUrl(link.code)}. Only you see the name. Leave it empty to show the link itself.
          </DialogDescription>
        </DialogHeader>
        {/* Mounted with the dialog, so it starts from what is saved each time. */}
        <NameForm {...link} onDone={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function NameForm({ guildId, code, name: saved, onDone }: { guildId: string; code: string; name: string | null; onDone(): void }) {
  const id = useId();
  const [name, setName] = useState(saved ?? "");
  const [pending, startTransition] = useActionTransition();

  function submit(event: FormEvent) {
    event.preventDefault();
    startTransition(async () => {
      const answer = await nameDiscordInvite({ guildId, code, name });
      if (!answer.success) {
        toast.error(answer.error, { duration: 10_000 });
        return;
      }
      toast.success(name.trim() ? "Name saved" : "Name removed");
      onDone();
    });
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor={id}>Name</Label>
        <Input id={id} className="h-11 md:h-9" value={name} maxLength={INVITE_NAME_MAX} placeholder="Instagram bio" onChange={(event) => setName(event.target.value)} />
      </div>
      <DialogFooter>
        <Button type="submit" className="h-11 md:h-9" disabled={pending}>
          {pending ? "Saving…" : "Save name"}
        </Button>
      </DialogFooter>
    </form>
  );
}

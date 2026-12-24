"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { UserPlus } from "lucide-react";
import { Button, Input, Label } from "@repo/ui";
import { grantSubscriptionAction } from "@/actions/users/subscriptions";
import { reportResult } from "@/components/shared/report-result";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/shared/responsive-dialog";
import { useActionTransition } from "@/hooks/use-action-transition";
import { endOfPickedDay } from "@/lib/users/plan-expiry";
import type { PaletteUser } from "@/types/users";
import { AccountPicker } from "./account-picker";

/** The plan in the database that an invite is. */
const INVITE_PLAN_ID = "discord_bot_invite";

interface InviteDialogProps {
  /** Already chosen, to invite somebody again. */
  initialAccount?: PaletteUser;
  /** What staff wrote with the invite they had. */
  initialNote?: string | null;
  /** Accounts whose invite still counts: inviting them again replaces it. */
  invitedIds: string[];
  onClose: () => void;
}

/** Gives an account the Discord bot. Mounted only while it's open, so every invite starts anew. */
export function InviteDialog({ initialAccount, initialNote, invitedIds, onClose }: InviteDialogProps) {
  const id = useId();
  const router = useRouter();
  const [account, setAccount] = useState(initialAccount ?? null);
  const [endDay, setEndDay] = useState("");
  const [note, setNote] = useState(initialNote ?? "");
  const [pending, startTransition] = useActionTransition();

  const invite = () => {
    if (!account || pending) return;
    startTransition(async () => {
      const result = await grantSubscriptionAction(account.id, INVITE_PLAN_ID, "active", endOfPickedDay(endDay), note.trim() || null);
      if (!reportResult(result, `${account.name} can use the bot in their own Discord servers now.`)) return;
      onClose();
      router.refresh();
    });
  };

  return (
    <ResponsiveDialog open onOpenChange={(open) => !open && onClose()} dismissible={!pending}>
      <ResponsiveDialogContent className="sm:max-w-[440px]">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Invite someone to the Discord bot</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            They can add our bot to their own Discord servers, starting right away. They don&apos;t get a message about it, so tell them
            yourself.
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <form
          id={`${id}-form`}
          className="space-y-4 py-2"
          onSubmit={(event) => {
            event.preventDefault();
            invite();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-account`}>Account</Label>
            <AccountPicker id={`${id}-account`} account={account} onChange={setAccount} />
            {account && invitedIds.includes(account.id) && (
              <p className="text-sm text-muted-foreground">They&apos;re invited already. This replaces the end date and the note.</p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-end`}>
              Last day <span className="text-xs text-muted-foreground">(leave empty for no end date)</span>
            </Label>
            <Input id={`${id}-end`} type="date" value={endDay} onChange={(event) => setEndDay(event.target.value)} className="h-11 md:h-9" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-note`}>
              Note <span className="text-xs text-muted-foreground">(optional, only staff see it)</span>
            </Label>
            <Input
              id={`${id}-note`}
              value={note}
              maxLength={1000}
              onChange={(event) => setNote(event.target.value)}
              placeholder="e.g. tests alerts for us"
              className="h-11 md:h-9"
            />
          </div>
        </form>
        {/* Primary button on top in the phone drawer, like the desktop footer puts it last. */}
        <ResponsiveDialogFooter className="max-md:flex-col-reverse">
          <Button variant="outline" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button type="submit" form={`${id}-form`} disabled={pending || !account}>
            {pending ? "Inviting…" : "Invite"}
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

/** The button at the top of the page. */
export function InviteButton({ invitedIds }: { invitedIds: string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button className="h-11 md:h-9" onClick={() => setOpen(true)}>
        <UserPlus aria-hidden />
        Invite
      </Button>
      {open && <InviteDialog invitedIds={invitedIds} onClose={() => setOpen(false)} />}
    </>
  );
}

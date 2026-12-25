"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { CreditCard, UserMinus, UserPlus } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  DropdownMenuItem,
} from "@repo/ui";
import { revokeSubscriptionAction } from "@/actions/users/subscriptions";
import { reportResult } from "@/components/shared/report-result";
import { RowMenu } from "@/components/shared/row-menu";
import { useActionTransition } from "@/hooks/use-action-transition";
import { InviteDialog } from "./invite-dialog";

interface InvitedAccountMenuProps {
  userId: string;
  name: string;
  subscriptionId: string;
  /** The invite counts now. */
  invited: boolean;
  /** Servers the bot is in for them. */
  servers: number;
  /** What staff wrote with the invite. */
  note: string | null;
}

/** What staff can do about one account's invite. */
export function InvitedAccountMenu({ userId, name, subscriptionId, invited, servers, note }: InvitedAccountMenuProps) {
  const [dialog, setDialog] = useState<"invite" | "withdraw" | null>(null);
  const close = () => setDialog(null);

  return (
    <>
      <RowMenu label={name}>
        {invited ? (
          <DropdownMenuItem variant="destructive" onSelect={() => setDialog("withdraw")}>
            <UserMinus aria-hidden />
            Withdraw
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem onSelect={() => setDialog("invite")}>
            <UserPlus aria-hidden />
            Invite again
          </DropdownMenuItem>
        )}
        {/* The end date and the note are changed there, like those of every plan. */}
        <DropdownMenuItem asChild>
          <Link href={`/users/${userId}/subscriptions`}>
            <CreditCard aria-hidden />
            Open their plans
          </Link>
        </DropdownMenuItem>
      </RowMenu>
      {dialog === "invite" && (
        <InviteDialog initialAccount={{ id: userId, name, email: null }} initialNote={note} invitedIds={[]} onClose={close} />
      )}
      {dialog === "withdraw" && <WithdrawDialog name={name} subscriptionId={subscriptionId} servers={servers} onClose={close} />}
    </>
  );
}

function WithdrawDialog({ name, subscriptionId, servers, onClose }: Pick<InvitedAccountMenuProps, "name" | "subscriptionId" | "servers"> & { onClose: () => void }) {
  const router = useRouter();
  const [pending, startTransition] = useActionTransition();

  const withdraw = (event: React.MouseEvent) => {
    // Stay open until the action answers, so a failure isn't hidden behind a closed dialog.
    event.preventDefault();
    startTransition(async () => {
      if (!reportResult(await revokeSubscriptionAction(subscriptionId), `${name}'s invite is withdrawn.`)) return;
      onClose();
      router.refresh();
    });
  };

  return (
    <AlertDialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Withdraw {name}&apos;s invite?</AlertDialogTitle>
          <AlertDialogDescription>
            {servers === 0
              ? "They can't add the bot to a server any more. You can invite them again later."
              : `The bot stops in their ${servers === 1 ? "server" : `${servers} servers`} right away: nothing new gets posted, and what is still running is finished. After 14 days it leaves. Invite them again before that and it goes on with the same settings.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Keep it</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={withdraw} disabled={pending}>
            {pending ? "Withdrawing…" : "Withdraw"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

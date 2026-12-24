"use client";

import { useState } from "react";
import { toast } from "sonner";
import { KeyRound, ShieldOff } from "lucide-react";
import { Button } from "@repo/ui";
import type { NodeKeyState } from "@repo/supabase/queries/obs-nodes/node-keys";
import { replaceNodeKeyAction, revokeNodeKeyAction } from "@/actions/nodes/keys";
import { LocalTime } from "@/components/shared/local-time";
import type { ManagedNode, NodeKind } from "@/components/shared/nodes/node-kind";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/shared/responsive-dialog";
import { useAwaitedRequest } from "@/hooks/use-awaited-request";

interface NodeKeyDialogProps {
  /** The node whose key it is about; null keeps the dialog closed. */
  node: ManagedNode | null;
  /** Undefined when the node has no key, or the keys couldn't be read. */
  keyState: NodeKeyState | undefined;
  kind: Pick<NodeKind<never, never>, "keys">;
  onClose: () => void;
  onRevoked: (nodeId: string) => void;
  onReplaced: (node: ManagedNode, result: { status: "linked" | "pending"; command: string }) => void;
}

/** Replace or revoke the key a node signs in with, and what each of them does. */
export function NodeKeyDialog({ node, keyState, kind, onClose, onRevoked, onReplaced }: NodeKeyDialogProps) {
  const [replacing, runReplace] = useAwaitedRequest();
  const [revoking, runRevoke] = useAwaitedRequest();
  const [confirming, setConfirming] = useState(false);
  // Keep the last node around so the text does not blank out while the dialog closes.
  const [shown, setShown] = useState(node);
  if (node && node !== shown) {
    setShown(node);
    setConfirming(false);
  }
  const busy = replacing || revoking;
  const revoked = shown?.status === "disabled";

  const replace = async () => {
    if (!node) return;
    const result = await runReplace(() => replaceNodeKeyAction({ kind: kind.keys.of, nodeId: node.id }));
    if (!result) return;
    if (!result.data) return void toast.error(result.error ?? "Couldn't make a new key. Try again.");
    onReplaced(node, result.data);
  };

  const revoke = async () => {
    if (!node) return;
    const result = await runRevoke(() => revokeNodeKeyAction({ kind: kind.keys.of, nodeId: node.id }));
    if (!result) return;
    if (result.error) return void toast.error(result.error);
    toast.success("Key revoked.");
    onRevoked(node.id);
  };

  return (
    <ResponsiveDialog open={!!node} onOpenChange={(open) => !open && !busy && onClose()}>
      <ResponsiveDialogContent>
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Key of {shown?.name}</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            {revoked ? (
              "This key is revoked: the node can't sign in."
            ) : (
              <>
                The node signs in to StreamWizard with this key.
                {keyState && (
                  <>
                    {" "}
                    It dates from <LocalTime iso={keyState.since} format="date" />.
                  </>
                )}
              </>
            )}
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>

        <div className="grid gap-6 text-sm">
          <section className="space-y-2">
            <h3 className="font-medium">Replace it</h3>
            <p className="text-muted-foreground">
              You get a command to run on the node. It puts the new key in place, so you don&apos;t install the node again. {kind.keys.restart}
            </p>
            <p className="text-muted-foreground">
              {revoked
                ? "The node is back as soon as it signs in with the new key."
                : "The old key works until the node signs in with the new one, and ends within a minute after that."}
            </p>
            <Button className="h-11 md:h-9" disabled={busy} onClick={replace}>
              <KeyRound aria-hidden="true" />
              {replacing ? "Making a key…" : "Make a new key"}
            </Button>
          </section>

          {!revoked && (
            <section className="space-y-2">
              <h3 className="font-medium">Revoke it</h3>
              <p className="text-muted-foreground">
                Within a minute the key is refused everywhere, and the node gets no new {kind.keys.work}. {kind.keys.afterRevoke} To use the node
                again, make a new key.
              </p>
              <p className="text-muted-foreground">If someone else has the key, revoke it first and then make a new one.</p>
              {confirming ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="destructive" className="h-11 md:h-9" disabled={busy} onClick={revoke}>
                    {revoking ? "Revoking…" : "Yes, revoke it"}
                  </Button>
                  <Button variant="outline" className="h-11 md:h-9" disabled={busy} onClick={() => setConfirming(false)}>
                    Keep it
                  </Button>
                </div>
              ) : (
                <Button
                  variant="outline"
                  className="h-11 text-destructive hover:text-destructive md:h-9"
                  disabled={busy}
                  onClick={() => setConfirming(true)}
                >
                  <ShieldOff aria-hidden="true" />
                  Revoke key
                </Button>
              )}
            </section>
          )}
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

"use client";

import { useState } from "react";
import { Copy } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
} from "@repo/ui";
import { copyToClipboard } from "@/lib/nodes/node-ui";

// Two pieces of the Manage tab (nodes-manage-section.tsx): a command that is
// shown once and the type-the-name delete confirm.

/** A command with a secret in it, to run on a node. */
export interface NodeCommand {
  title: string;
  description: string;
  command: string;
}

export function NodeCommandCard({ title, description, command, onDismiss }: NodeCommand & { onDismiss: () => void }) {
  return (
    <Card className="border-amber-500/50">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {/* A long one-liner: it wraps and scrolls inside this box, never the page. */}
        <pre className="max-h-60 overflow-auto rounded-md bg-muted p-3 text-xs break-all whitespace-pre-wrap">{command}</pre>
        <div className="flex flex-wrap gap-2">
          <Button className="h-11 md:h-9" onClick={() => copyToClipboard(command, "Command")}>
            <Copy aria-hidden="true" />
            Copy command
          </Button>
          <Button variant="outline" className="h-11 md:h-9" onClick={onDismiss}>
            I&apos;ve saved it
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

interface NamedNode {
  id: string;
  name: string;
}

export function DeleteNodeDialog({
  node,
  leftRunning,
  pending,
  onClose,
  onDelete,
}: {
  /** The node being deleted; null keeps the dialog closed. */
  node: NamedNode | null;
  /** What keeps running on the box: "instances" or "sessions". */
  leftRunning: string;
  /** While the server is asked. It ends either way: see useAwaitedRequest. */
  pending: boolean;
  onClose: () => void;
  /** The parent clears `node` once the node is gone. */
  onDelete: (id: string) => void;
}) {
  const [confirmText, setConfirmText] = useState("");
  // Keep the last node around so the text does not blank out while the dialog closes.
  const [shown, setShown] = useState(node);
  if (node && node !== shown) {
    setShown(node);
    setConfirmText("");
  }
  const name = shown?.name ?? "";

  return (
    <AlertDialog
      open={!!node}
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this node?</AlertDialogTitle>
          <AlertDialogDescription>
            &quot;{name}&quot; will be removed. Any {leftRunning}{" "}
            already running on it aren&apos;t cleaned up by this action. This can&apos;t be undone. Type{" "}
            <span className="font-mono font-semibold break-all">{name}</span> to confirm.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <Input
          autoFocus
          aria-label="Node name"
          autoComplete="off"
          autoCapitalize="none"
          value={confirmText}
          onChange={(e) => setConfirmText(e.target.value)}
          placeholder={name}
        />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Keep it</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending || !node || confirmText !== node.name}
            onClick={(e) => {
              // Stay open until the server answers, so a failure is not lost behind a closed dialog.
              e.preventDefault();
              if (node) onDelete(node.id);
            }}
          >
            {pending ? "Deleting…" : "Delete"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

"use client";

import type { PreviewAction } from "@repo/workflows/try-it-preview";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@repo/ui";
import { cn } from "@/lib/utils";

type TestConfirmProps = {
  /** Null keeps the window closed. */
  actions: PreviewAction[] | null;
  /** Set when there are unsaved edits, which confirming saves before the test runs; `live`: the workflow is on, so what is saved is live. */
  savesFirst?: { live: boolean } | false;
  /** "Run again" uses a past event; "Try it" the values in its form. */
  replay?: boolean;
  onConfirm(): void;
  onCancel(): void;
};

function ActionCard({ action }: { action: PreviewAction }) {
  return (
    <li className="bg-muted/50 rounded-lg border p-3 text-sm">
      {action.when.length > 0 && <p className="text-muted-foreground mb-1 text-xs">{action.when.join(", then ")}</p>}
      <p className={cn("font-medium", action.skipped && "text-muted-foreground")}>{action.step}</p>
      {action.skipped ? (
        <p className="text-muted-foreground mt-1" data-record="true">
          {action.skipped}
        </p>
      ) : (
        action.details.length > 0 && (
          <dl className="mt-1 space-y-0.5">
            {action.details.map((detail) => (
              <div key={detail.label} className="flex gap-2">
                <dt className="text-muted-foreground shrink-0">{detail.label}:</dt>
                <dd className="min-w-0 break-words">{detail.value}</dd>
              </div>
            ))}
          </dl>
        )
      )}
    </li>
  );
}

/** "This test is real": every action the test will take, with its text filled in, and whether it saves first, before it runs. */
export function TestConfirm({ actions, savesFirst = false, replay = false, onConfirm, onCancel }: TestConfirmProps) {
  return (
    <AlertDialog open={actions !== null} onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent className="max-w-lg">
        <AlertDialogHeader>
          <AlertDialogTitle data-record="true">{savesFirst ? "Save your changes and try it?" : "This does it for real"}</AlertDialogTitle>
          <AlertDialogDescription data-record="true">
            {savesFirst && (
              <span className="text-foreground mb-2 block">
                Try it runs the saved version, so your changes are saved first.
                {savesFirst.live && " This workflow is on, so your viewers get them too."}
              </span>
            )}
            {replay
              ? "It runs again for real, for the same person. This is what it will do:"
              : "Try it runs your workflow for real. A Twitch name you typed is that real account. This is what it will do:"}
          </AlertDialogDescription>
        </AlertDialogHeader>

        {actions && actions.length === 0 ? (
          <p className="text-muted-foreground text-sm" data-record="true">
            Nothing on Twitch, in Discord or on your overlay with these values. It only checks, waits and reads.
          </p>
        ) : (
          <ol className="max-h-80 space-y-2 overflow-y-auto">
            {actions?.map((action) => (
              <ActionCard key={action.nodeId} action={action} />
            ))}
          </ol>
        )}

        <p className="text-muted-foreground text-xs" data-record="true">
          Messages are tagged [test]. Nobody gets a ping in Discord, and your saved values stay as they are.
        </p>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{savesFirst ? "Save and try it" : "Run it for real"}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

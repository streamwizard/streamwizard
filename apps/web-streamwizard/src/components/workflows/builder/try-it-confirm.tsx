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

/** Once per browser session the streamer sees what a test really sends before it runs. */
const SEEN_KEY = "sw.workflows.try-it-warned";

export function tryItWarningSeen(): boolean {
  try {
    return sessionStorage.getItem(SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

function markWarningSeen(): void {
  try {
    sessionStorage.setItem(SEEN_KEY, "1");
  } catch {
    // Private mode without storage: the warning just shows again next time.
  }
}

type TryItConfirmProps = {
  actions: PreviewAction[] | null;
  onConfirm(): void;
  onCancel(): void;
};

/** "This test is real": every action the test will take, with its text filled in, before it runs. */
export function TryItConfirm({ actions, onConfirm, onCancel }: TryItConfirmProps) {
  return (
    <AlertDialog open={actions !== null} onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent className="max-w-lg">
        <AlertDialogHeader>
          <AlertDialogTitle data-record="true">This test does it for real</AlertDialogTitle>
          <AlertDialogDescription data-record="true">
            Try it runs your workflow on your real channel. A name you typed is that real Twitch account. This is what it will do:
          </AlertDialogDescription>
        </AlertDialogHeader>

        {actions && actions.length === 0 ? (
          <p className="text-muted-foreground text-sm" data-record="true">
            Nothing on Twitch or your overlay with these values. It only checks and waits.
          </p>
        ) : (
          <ol className="max-h-80 space-y-2 overflow-y-auto">
            {actions?.map((action, index) => (
              <li key={action.nodeId} className="bg-muted/50 rounded-lg border p-3 text-sm">
                <p className="font-medium">
                  {index + 1}. {action.step}
                </p>
                {action.details.length > 0 && (
                  <dl className="mt-1 space-y-0.5">
                    {action.details.map((detail) => (
                      <div key={detail.label} className="flex gap-2">
                        <dt className="text-muted-foreground shrink-0">{detail.label}:</dt>
                        <dd className="break-words">{detail.value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </li>
            ))}
          </ol>
        )}

        <p className="text-muted-foreground text-xs" data-record="true">
          You see this once per session. Chat messages are tagged [test].
        </p>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              markWarningSeen();
              onConfirm();
            }}
          >
            Run it for real
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

"use client";

import { useState } from "react";
import { useActionTransition } from "@/hooks/use-action-transition";
import { Workflow } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@repo/ui";
import { resetOverlayItemLiveState } from "@/actions/overlays/live-state";

/** Shown for an element a workflow changed on stream: the editor shows the design, OBS doesn't, and this says why. */
export function WorkflowChangeNote({ itemId }: { itemId: string }) {
  const [done, setDone] = useState(false);
  const [pending, startTransition] = useActionTransition();
  if (done) return null;

  const reset = () =>
    startTransition(async () => {
      const { success, error } = await resetOverlayItemLiveState(itemId);
      if (!success) {
        toast.error(error ?? "Couldn't put it back.");
        return;
      }
      setDone(true);
      toast.success("It's back to how you designed it.");
    });

  return (
    <div className="space-y-2 rounded-md border bg-muted/40 p-3">
      <p className="flex items-start gap-2 text-xs">
        <Workflow className="mt-0.5 size-3.5 shrink-0" />A workflow changed this on stream, so OBS can show something else than you see here.
      </p>
      <Button type="button" variant="outline" size="sm" className="w-full" disabled={pending} onClick={reset}>
        {pending ? "Putting it back" : "Put it back"}
      </Button>
    </div>
  );
}

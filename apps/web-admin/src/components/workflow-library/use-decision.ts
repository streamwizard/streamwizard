"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import type { ActionResult } from "@/lib/actions/action-error";

/** Runs a review decision: a failure is a toast and nothing moves, a success reloads the list. */
export function useDecision() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const decide = (action: () => Promise<ActionResult>, done: string, onDone?: () => void) =>
    startTransition(async () => {
      const { error } = await action().catch(() => ({ error: "The request didn't go through. Try again." }));
      if (error) {
        toast.error(error);
        return;
      }
      toast.success(done);
      onDone?.();
      router.refresh();
    });
  return { pending, decide };
}

"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { useActionTransition } from "@/hooks/use-action-transition";
import { requestOrFail } from "@/lib/actions/guard-request";

type MakeWorkflow = () => Promise<{ data: { workflowId: string; noCommand?: string | null } | null; error: string | null }>;

/** Makes a workflow and opens it in the builder. `creating` is the key of the one being made, so its button can say so. */
export function useCreateWorkflow() {
  const router = useRouter();
  const [pending, startTransition] = useActionTransition();
  const [key, setKey] = useState<string | null>(null);

  function create(nextKey: string, make: MakeWorkflow) {
    setKey(nextKey);
    startTransition(async () => {
      const { data, error } = await requestOrFail(
        make,
        (error) => ({ data: null, error }),
        "StreamWizard didn't answer. Check if the new workflow is in your list before you try again.",
      );
      if (error || !data) {
        toast.error(error ?? "Couldn't make that workflow. Try again in a minute.");
        return;
      }
      if (data.noCommand) toast.warning("Your workflow has no command yet", { description: data.noCommand });
      router.push(`/dashboard/workflows/${data.workflowId}`);
    });
  }

  return { creating: pending ? key : null, create };
}

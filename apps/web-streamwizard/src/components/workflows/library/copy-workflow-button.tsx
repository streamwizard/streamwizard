"use client";

import { Button } from "@repo/ui";
import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useActionTransition } from "@/hooks/use-action-transition";
import { toast } from "sonner";
import { createWorkflowFromShared } from "@/actions/workflows/share";
import { requestOrFail } from "@/lib/actions/guard-request";
import { browserTimeZone } from "@/lib/workflows/time-zone";

/** Makes your own copy of a shared workflow and opens it in the builder. */
export function CopyWorkflowButton({ slug, atLimit }: { slug: string; atLimit: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useActionTransition();

  const copy = () =>
    startTransition(async () => {
      const { data, error } = await requestOrFail(
        () => createWorkflowFromShared(slug, browserTimeZone()),
        (error) => ({ data: null, error }),
        "StreamWizard didn't answer. Check if the copy is in your workflows before you try again.",
      );
      if (error || !data) toast.error(error ?? "Couldn't copy that workflow. Try again in a minute.");
      else router.push(`/dashboard/workflows/${data.workflowId}`);
    });

  return (
    <Button onClick={copy} disabled={pending || atLimit}>
      {pending && <Loader2 className="animate-spin" aria-hidden />}
      Use this workflow
    </Button>
  );
}

"use client";

import { toast } from "sonner";
import { Button } from "@repo/ui";
import { closeAlert } from "@/actions/alerts/close";
import { useActionTransition } from "@/hooks/use-action-transition";

export function CloseAlertButton({ stateId }: { stateId: string }) {
  const [pending, startTransition] = useActionTransition();
  const close = async () => {
    const { error } = await closeAlert({ stateId });
    if (error) toast.error(error);
    else toast.success("Alert closed. It opens again if the problem is still there.");
  };

  return (
    <Button
      variant="outline"
      size="sm"
      disabled={pending}
      className="h-9 text-xs md:h-7"
      onClick={() => startTransition(close)}
    >
      Close
    </Button>
  );
}

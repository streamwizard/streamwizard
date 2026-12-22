"use client";

import { useRouter } from "next/navigation";
import { Undo2 } from "lucide-react";
import { Button } from "@repo/ui/components/ui/button";
import { useDiscardChanges } from "@/hooks/use-discard-changes";
import { useDraftReplacement } from "@/hooks/use-draft-replacement";
import { DiscardDialog } from "./discard-dialog";
import { ReplacingDialog } from "./replacing-dialog";

/** On the compare page: puts the draft back to what is on the site and opens it. */
export function DiscardButton({ contentId, lockVersion }: { contentId: string; lockVersion: number }) {
  const router = useRouter();
  const { replacement, replace } = useDraftReplacement(() => {
    router.push(`/content/${contentId}`);
    router.refresh();
  });
  const discard = useDiscardChanges(contentId, (action) => action(lockVersion), replace);
  return (
    <>
      <Button variant="outline" size="sm" className="h-11 md:h-8" onClick={() => discard.setOpen(true)}>
        <Undo2 aria-hidden />
        Discard changes
      </Button>
      <DiscardDialog {...discard} />
      <ReplacingDialog replacement={replacement} />
    </>
  );
}

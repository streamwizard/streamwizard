"use client";

import { useRouter } from "next/navigation";
import { GitCompare } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@repo/ui/components/ui/button";
import { useActionTransition } from "@/hooks/use-action-transition";
import { LIVE_VERSION } from "@/lib/cms/revisions/revision-kinds";

interface UnpublishedChangesProps {
  contentId: string;
  /** Saves pending edits first, so they are in the comparison. False when that failed. */
  flush: () => Promise<boolean>;
}

/** Says that the draft isn't what is on the site, and opens the comparison. */
export function UnpublishedChanges({ contentId, flush }: UnpublishedChangesProps) {
  const router = useRouter();
  const [pending, start] = useActionTransition();
  const compare = () =>
    start(async () => {
      if (!(await flush())) return void toast.error("Save first: this compares the saved draft with the site.");
      router.push(`/content/${contentId}/revisions/${LIVE_VERSION}`);
    });
  return (
    <Button
      variant="secondary"
      size="sm"
      className="h-11 rounded-full text-xs md:h-6 md:px-2.5"
      title="See what changed since publishing"
      onClick={compare}
      disabled={pending}
    >
      <GitCompare aria-hidden />
      Unpublished changes
    </Button>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { Undo2 } from "lucide-react";
import { Button } from "@repo/ui/components/ui/button";
import { leaveForEditor, type PartToBringBack } from "@/lib/cms/editor/handoff";

interface BringBackButtonProps extends Omit<PartToBringBack, "kind"> {
  contentId: string;
}

/** Opens the editor, which puts this part of the version in the draft (editor/brought-back). */
export function BringBackButton({ contentId, ...part }: BringBackButtonProps) {
  const router = useRouter();
  return (
    <Button
      variant="outline"
      size="sm"
      className="h-11 shrink-0 md:h-8"
      aria-label={`Bring this back: ${part.label}`}
      onClick={() => {
        leaveForEditor(contentId, { kind: "part", ...part });
        router.push(`/content/${contentId}`);
      }}
    >
      <Undo2 aria-hidden />
      Bring this back
    </Button>
  );
}

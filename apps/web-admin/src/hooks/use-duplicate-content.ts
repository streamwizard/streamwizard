"use client";

import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { duplicateContentAction } from "@/actions/cms/duplicate";
import { useActionTransition } from "@/hooks/use-action-transition";

/** Saves what is unsaved, then runs `job`. Null when the save failed, and then `job` didn't run. */
type SaveFirst = <R>(job: () => Promise<R>) => Promise<R | null>;

/**
 * Duplicates a post and opens the copy. The copy is made from what is saved,
 * so the editor passes its flushThen to get the last words in.
 */
export function useDuplicateContent(id: string): [boolean, (saveFirst?: SaveFirst) => void] {
  const router = useRouter();
  const [pending, start] = useActionTransition();

  const duplicate = (saveFirst?: SaveFirst) =>
    start(async () => {
      const copy = () => duplicateContentAction({ id });
      const result = saveFirst ? await saveFirst(copy) : await copy();
      if (!result) {
        return void toast.error("Couldn't save your last changes, so there's no copy yet.", {
          action: { label: "Copy the last save", onClick: () => duplicate() },
        });
      }
      if (result.error || !result.id) return void toast.error(result.error ?? "Couldn't duplicate it. Try again?");
      toast.success("Duplicated. This is the copy.");
      router.push(`/content/${result.id}`);
    });

  return [pending, duplicate];
}

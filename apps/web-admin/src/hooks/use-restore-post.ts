"use client";

import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { untrashContentAction } from "@/actions/cms/content";
import { useActionTransition } from "@/hooks/use-action-transition";

/** Takes a post out of the trash, and shows the page as it is after that. */
export function useRestorePost(id: string): [boolean, () => void] {
  const router = useRouter();
  const [pending, start] = useActionTransition();
  const restore = () =>
    start(async () => {
      const result = await untrashContentAction(id);
      if (result.error) return void toast.error(result.error);
      toast.success("Restored as a draft.");
      router.refresh();
    });
  return [pending, restore];
}

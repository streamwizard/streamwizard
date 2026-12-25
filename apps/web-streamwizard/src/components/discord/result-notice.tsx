"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { X } from "lucide-react";
import { Button } from "@repo/ui";
import { discordResult } from "@/lib/discord/results";
import { Notice } from "./notice";

/**
 * What came of a visit to Discord, or of a server that was removed: the `result`
 * in the address. In the layout of a server, because a visit ends on the page
 * it started from.
 */
export function ResultNotice() {
  const router = useRouter();
  const pathname = usePathname();
  const result = discordResult(useSearchParams().get("result") ?? undefined);
  if (!result) return null;

  return (
    <Notice good={result.good}>
      <div className="flex items-start justify-between gap-3">
        <p data-record="true">{result.text}</p>
        <Button
          variant="ghost"
          size="icon"
          className="-my-1.5 h-8 w-8 shrink-0"
          aria-label="Hide this message"
          onClick={() => router.replace(pathname, { scroll: false })}
        >
          <X className="h-4 w-4" />
        </Button>
      </div>
    </Notice>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { Button } from "@repo/ui/components/ui/button";
import { Card } from "@repo/ui/components/ui/card";
import { useActionTransition } from "@/hooks/use-action-transition";
import { cn } from "@/lib/utils";

/** The numbers couldn't be read. The rest of the page still works. */
export function AnalyticsFailed({ className }: { className?: string }) {
  const router = useRouter();
  const [pending, startTransition] = useActionTransition();
  return (
    <Card role="alert" className={cn("gap-3 p-4 text-sm", className)}>
      <p data-record="true">We couldn&apos;t load the numbers of your server. They aren&apos;t gone.</p>
      <Button variant="outline" size="sm" className="h-11 self-start md:h-8" disabled={pending} onClick={() => startTransition(async () => router.refresh())}>
        {pending ? "Loading…" : "Try again"}
      </Button>
    </Card>
  );
}

"use client";

import { Badge, Button, Card, CardContent, CardFooter, CardHeader, CardTitle } from "@repo/ui";
import { StepOutline } from "@repo/ui/components/step-outline";
import type { OutlineStep } from "@repo/workflows/library/outline";
import { Check, X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { approveShared, refuseShared } from "@/actions/workflow-library/workflow-library";
import { LocalTime } from "@/components/shared/local-time";
import { ReasonDialog } from "@/components/workflow-library/reason-dialog";
import { useDecision } from "@/components/workflow-library/use-decision";

export interface ReviewItem {
  id: string;
  submissionId: string;
  submittedAt: string;
  name: string;
  description: string;
  maker: { userId: string; twitchName: string | null; shows: boolean };
  /** Null when the stored workflow can't be read: it can only be refused. */
  steps: OutlineStep[] | null;
  /** What the library shows now, when this is a change to it. */
  live: { name: string; description: string; steps: OutlineStep[] } | null;
}

/** One submission with everything in it that would become public. */
export function ReviewCard({ item }: { item: ReviewItem }) {
  const { pending, decide } = useDecision();
  const [refusing, setRefusing] = useState(false);
  const { id, submissionId } = item;

  return (
    <Card>
      <CardHeader className="gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="text-base [overflow-wrap:anywhere]">{item.name}</CardTitle>
          <Badge variant="secondary">{item.live ? "Change" : "New"}</Badge>
        </div>
        <p className="text-sm whitespace-pre-line [overflow-wrap:anywhere]">{item.description}</p>
        <p className="text-xs text-muted-foreground">
          By{" "}
          <Link href={`/users/${item.maker.userId}`} className="underline">
            {item.maker.twitchName ?? "someone without Twitch"}
          </Link>{" "}
          ({item.maker.shows ? "name shows in the library" : "name stays hidden"}), sent <LocalTime iso={item.submittedAt} format="date" />
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        {item.steps ? <StepOutline steps={item.steps} /> : <p className="text-sm text-destructive">This workflow can&apos;t be read, so it can&apos;t be approved.</p>}
        {item.live && (
          <details className="text-sm">
            <summary className="cursor-pointer">What the library shows now</summary>
            <div className="mt-3 space-y-3">
              <p className="font-medium [overflow-wrap:anywhere]">{item.live.name}</p>
              <p className="whitespace-pre-line [overflow-wrap:anywhere]">{item.live.description}</p>
              <StepOutline steps={item.live.steps} />
            </div>
          </details>
        )}
      </CardContent>
      <CardFooter className="gap-2">
        <Button className="h-11 md:h-9" disabled={pending || !item.steps} onClick={() => decide(() => approveShared({ id, submissionId }), `"${item.name}" is in the library.`)}>
          <Check aria-hidden />
          Approve
        </Button>
        <Button variant="outline" className="h-11 text-destructive hover:text-destructive md:h-9" disabled={pending} onClick={() => setRefusing(true)}>
          <X aria-hidden />
          Refuse
        </Button>
      </CardFooter>
      {refusing && (
        <ReasonDialog
          title={`Refuse "${item.name}"?`}
          description={item.live ? "The library keeps the version it has. The maker can change it and send it again." : "It doesn't go in the library. The maker keeps their workflow and can send it again."}
          confirmLabel="Refuse"
          pending={pending}
          onCancel={() => setRefusing(false)}
          onConfirm={(note) => decide(() => refuseShared({ id, submissionId, note }), `"${item.name}" was refused.`, () => setRefusing(false))}
        />
      )}
    </Card>
  );
}

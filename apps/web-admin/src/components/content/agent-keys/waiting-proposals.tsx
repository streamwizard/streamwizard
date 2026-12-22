import Link from "next/link";
import { Card, CardContent } from "@repo/ui/components/ui/card";
import { PersonName } from "@/components/content/person-name";
import { LocalTime } from "@/components/shared/local-time";
import type { CmsPerson } from "@/types/cms";

export interface WaitingProposal {
  id: string;
  contentId: string;
  /** Of the post it is about. */
  title: string;
  agent: string;
  owner: CmsPerson | null;
  createdAt: string;
}

/** Changes agents proposed that wait for an answer, each with a link to its post. */
export function WaitingProposals({ proposals }: { proposals: WaitingProposal[] }) {
  return (
    <section className="space-y-2" aria-labelledby="waiting-proposals">
      <h2 id="waiting-proposals" className="text-base font-semibold">
        Proposed changes
      </h2>
      <Card className="py-0">
        <CardContent className="px-0">
          <ul className="divide-y">
            {proposals.map((proposal) => (
              <li key={proposal.id}>
                <Link
                  href={`/content/${proposal.contentId}`}
                  className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2 text-sm hover:bg-muted/60"
                >
                  <span className="min-w-0 truncate font-medium">{proposal.title}</span>
                  <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                    <PersonName person={proposal.owner} agent={proposal.agent} />
                    <LocalTime iso={proposal.createdAt} format="relative" />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </section>
  );
}

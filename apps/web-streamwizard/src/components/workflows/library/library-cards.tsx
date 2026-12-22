import Link from "next/link";
import { StepIcon } from "@/components/workflows/step-icon";
import type { LibraryCard } from "@/lib/workflows/library";

/** "3 steps · by someone · Comes with Cloud OBS" */
export function LibraryFacts({ workflow }: { workflow: Pick<LibraryCard, "stepCount" | "maker" | "needs"> }) {
  const facts = [
    `${workflow.stepCount} ${workflow.stepCount === 1 ? "step" : "steps"}`,
    ...(workflow.maker ? [`by ${workflow.maker}`] : []),
    ...workflow.needs.map((product) => `needs ${product}`),
  ];
  return <p className="text-muted-foreground text-xs">{facts.join(" · ")}</p>;
}

/** The library's workflows as cards. The whole card is the link; `basePath` is the page they open on. */
export function LibraryCards({ workflows, basePath }: { workflows: LibraryCard[]; basePath: string }) {
  return (
    <ul className="grid gap-3 sm:grid-cols-2">
      {workflows.map((workflow) => (
        <li key={workflow.slug}>
          <Link
            href={`${basePath}/${workflow.slug}`}
            className="bg-card hover:bg-muted/50 focus-visible:ring-ring flex h-full items-start gap-3 rounded-xl border p-4 transition-colors focus-visible:ring-2 focus-visible:outline-none"
          >
            <div className="bg-primary/10 text-primary flex size-10 shrink-0 items-center justify-center rounded-lg">
              <StepIcon name={workflow.icon} className="size-5" />
            </div>
            <div className="min-w-0 space-y-1">
              <h2 className="font-medium [overflow-wrap:anywhere]">{workflow.name}</h2>
              <p className="text-muted-foreground line-clamp-3 text-sm [overflow-wrap:anywhere]">{workflow.description}</p>
              <LibraryFacts workflow={workflow} />
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}

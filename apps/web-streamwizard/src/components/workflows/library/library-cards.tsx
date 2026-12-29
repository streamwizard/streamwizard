import Link from "next/link";
import { StepTile } from "@/components/shared/workflows/step-tile";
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

/** Makes a card's title cover the whole card, so a click anywhere on it works. */
const COVERS_CARD = "text-left outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring";

/** The library's workflows as cards: links to a page under `basePath`, or buttons that call `onPick`. */
export function LibraryCards(props: { workflows: LibraryCard[] } & ({ basePath: string } | { onPick(slug: string): void })) {
  return (
    <ul className="grid gap-3 sm:grid-cols-2">
      {props.workflows.map((workflow) => (
        <li key={workflow.slug} className="bg-card hover:bg-muted/50 relative flex items-start gap-3 rounded-xl border p-4 transition-colors">
          <StepTile name={workflow.icon} />
          <div className="min-w-0 space-y-1">
            <h2 className="font-medium [overflow-wrap:anywhere]">
              {"basePath" in props ? (
                <Link href={`${props.basePath}/${workflow.slug}`} className={COVERS_CARD}>
                  {workflow.name}
                </Link>
              ) : (
                <button type="button" onClick={() => props.onPick(workflow.slug)} className={COVERS_CARD}>
                  {workflow.name}
                </button>
              )}
            </h2>
            <p className="text-muted-foreground line-clamp-3 text-sm [overflow-wrap:anywhere]">{workflow.description}</p>
            <LibraryFacts workflow={workflow} />
          </div>
        </li>
      ))}
    </ul>
  );
}

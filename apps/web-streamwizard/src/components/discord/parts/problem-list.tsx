import { TriangleAlert } from "lucide-react";

/** What doesn't work right now, one sentence each. Nothing when all is well. See problemTexts(). */
export function ProblemList({ problems }: { problems: readonly string[] }) {
  if (problems.length === 0) return null;
  return (
    <ul className="space-y-1.5">
      {problems.map((problem) => (
        <li key={problem} className="flex items-start gap-2 text-sm text-amber-700 dark:text-amber-400">
          <TriangleAlert aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="min-w-0">{problem}</span>
        </li>
      ))}
    </ul>
  );
}

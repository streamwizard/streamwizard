import { DemoFrame } from "@/components/public/common/demo-frame";

/** Why somebody who joined last can still go first. */

const WAITING = [
  { name: "SnackSam", why: "Hasn't played yet" },
  { name: "NoScopeNina", why: "Hasn't played yet" },
  { name: "BossBente", why: "Joined last, but hasn't played yet" },
  { name: "LootLars", why: "Already had a turn" },
] as const;

export function OrderExample() {
  return (
    <DemoFrame label="Example. New people first is on.">
      <ol className="divide-y divide-white/[0.08]">
        {WAITING.map(({ name, why }, index) => (
          <li key={name} className="flex items-center gap-4 px-5 py-4">
            <span className="w-5 text-lg font-semibold text-purple-300 tabular-nums">{index + 1}</span>
            <span className="min-w-0">
              <span className="block font-medium">{name}</span>
              <span className="block text-sm text-muted-foreground">{why}</span>
            </span>
          </li>
        ))}
      </ol>
    </DemoFrame>
  );
}

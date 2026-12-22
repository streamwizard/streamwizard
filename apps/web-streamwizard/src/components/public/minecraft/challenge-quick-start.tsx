import Link from "next/link";
import { type ChallengeLoader, type ChallengeStep, defaultQuickStartSteps } from "@repo/cms";
import { SERVER_GUIDE_PATH } from "@/lib/minecraft/server-guide";
import { BlockTile } from "./block-tile";
import { InlineCode } from "./inline-code";
import { PURPLE_INK, TEXT_LINK } from "./styles";

// The quick start block: the steps the author wrote in the editor, side by
// side. A block saved without steps shows the defaults for the loader. No
// server tutorial here: that's a guide of its own (SERVER_GUIDE_PATH), linked
// once it exists.

export function ChallengeQuickStart({
  steps,
  loader,
  minecraftVersion,
}: {
  steps: ChallengeStep[];
  loader: ChallengeLoader;
  minecraftVersion: string;
}) {
  const shown = steps.length > 0 ? steps : defaultQuickStartSteps(loader);
  const vars = { version: minecraftVersion || "the right version" };
  // 1-3 steps in one row, 4 as 2x2, 5-6 in rows of 3. Full class names so Tailwind finds them.
  const columns =
    ["", "md:grid-cols-1", "md:grid-cols-2", "md:grid-cols-3", "md:grid-cols-2"][shown.length] ?? "md:grid-cols-3";
  return (
    <div>
      <ol className={`grid gap-px overflow-hidden rounded-xl border border-foreground/[0.1] bg-foreground/[0.08] ${columns}`}>
        {shown.map((step, index) => (
          <li key={index} className="bg-background dark:bg-[oklch(0.17_0_0)] p-5">
            <BlockTile className={`size-7 font-mono text-xs ${PURPLE_INK}`}>
              <span aria-hidden>{index + 1}</span>
            </BlockTile>
            {step.title && (
              <h3 className="mt-3 font-semibold text-foreground">
                <InlineCode text={step.title} vars={vars} />
              </h3>
            )}
            {step.body && (
              <p className="mt-1 text-sm leading-6 text-muted-foreground">
                <InlineCode text={step.body} vars={vars} />
              </p>
            )}
          </li>
        ))}
      </ol>

      {SERVER_GUIDE_PATH && (
        <p className="mt-5 text-sm leading-6 text-muted-foreground">
          New to servers?{" "}
          <Link href={SERVER_GUIDE_PATH} className={TEXT_LINK}>
            Read the guide
          </Link>
        </p>
      )}
    </div>
  );
}

import type { ChallengeCommand, ChallengeLoader } from "@repo/cms";
import { CommandText } from "./command-text";
import { CopyCommandButton } from "./copy-command-button";
import { InlineCode } from "./inline-code";

// The README's commands as one list. Wide screens get three columns (the
// command, what it does, copy); a phone stacks the description under the
// command with the copy button on the right. Paper challenges share one
// /challenge command, so they get the note about op and Tab hints.

const ROW =
  "grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1 py-2.5 pl-4 pr-2 sm:pl-5 " +
  "[grid-template-areas:'cmd_copy'_'desc_copy'] " +
  "md:grid-cols-[minmax(0,18rem)_minmax(0,1fr)_auto] md:gap-x-6 md:[grid-template-areas:'cmd_desc_copy']";

export function ChallengeCommands({ commands, loader }: { commands: ChallengeCommand[]; loader: ChallengeLoader }) {
  return (
    <div>
      <ul className="divide-y divide-foreground/[0.06] rounded-xl border border-foreground/[0.08] bg-foreground/[0.02]">
        {commands.map((item, index) => (
          <li key={`${index}-${item.command}`} className={ROW}>
            <CommandText command={item.command} className="pt-1.5 text-sm leading-6 [grid-area:cmd]" />
            {item.description && (
              <p className="text-sm leading-6 text-muted-foreground [grid-area:desc] md:pt-1.5">
                <InlineCode text={item.description} />
              </p>
            )}
            <div className="[grid-area:copy]">
              <CopyCommandButton command={item.command} />
            </div>
          </li>
        ))}
      </ul>
      {loader === "paper" && (
        <p className="mt-4 text-sm leading-6 text-muted-foreground">
          <InlineCode text="Every command needs op (the `challenge.admin` permission). Press Tab in game for a hint at every word." />
        </p>
      )}
    </div>
  );
}

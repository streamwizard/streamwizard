import { FaDiscord, FaTwitch } from "react-icons/fa";
import type { CommandDraft } from "@/lib/commands/draft";
import { exampleOf, typedName } from "@/lib/commands/describe";

const BOX = "bg-muted space-y-1 rounded-lg p-3 text-sm [overflow-wrap:anywhere]";

/** What chat sees, with made-up people and numbers. */
export function CommandExample({ draft, hasDiscord }: { draft: CommandDraft; hasDiscord: boolean }) {
  const name = typedName(draft.name) || "command";
  const answer = exampleOf(draft.answer, draft.builtin) || <span className="text-muted-foreground">Your answer</span>;
  return (
    <section className="space-y-3 self-start md:sticky md:top-0 md:col-start-2 md:row-span-2 md:row-start-1" aria-label="Example">
      <h3 className="text-sm font-medium">Looks like this</h3>
      {draft.onTwitch && (
        <div className={BOX}>
          <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
            <FaTwitch className="size-3.5" aria-hidden /> Twitch chat
          </p>
          <p>
            <span className="font-medium">Alex</span>: !{name}
          </p>
          <p>
            <span className="font-medium">StreamWizard</span>: {answer}
          </p>
        </div>
      )}
      {hasDiscord && draft.onDiscord && (
        <div className={BOX}>
          <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
            <FaDiscord className="size-3.5" aria-hidden /> Discord
          </p>
          <p className="text-muted-foreground">Alex used /{name}</p>
          <p>
            <span className="font-medium">StreamWizard</span>: {answer}
          </p>
        </div>
      )}
    </section>
  );
}

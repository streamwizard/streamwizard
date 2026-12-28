import { Badge } from "@repo/ui";
import { Reply } from "lucide-react";
import type { ReactNode } from "react";
import { FaDiscord, FaTwitch } from "react-icons/fa";
import { StreamWizardLogo } from "@/components/shared/streamwizard-logo";
import { exampleOf, typedName } from "@/lib/commands/describe";
import type { CommandDraft } from "@/lib/commands/draft";

function Chat({ icon, name, children }: { icon: ReactNode; name: string; children: ReactNode }) {
  return (
    <div className="bg-background rounded-lg border text-sm [overflow-wrap:anywhere]">
      <p className="flex items-center gap-2 border-b px-3 py-2 font-medium">
        {icon}
        {name}
      </p>
      <div className="space-y-2 p-3">{children}</div>
    </div>
  );
}

/** What chat sees, with made-up people and numbers. */
export function CommandExample({ draft, hasDiscord }: { draft: CommandDraft; hasDiscord: boolean }) {
  const name = typedName(draft.name) || "command";
  const answer = exampleOf(draft.answer, draft.builtin) || <span className="text-muted-foreground">Your answer</span>;
  return (
    <section className="md:bg-muted/40 md:col-start-2 md:row-span-2 md:row-start-1 md:border-l md:p-6" aria-label="Example">
      <div className="space-y-3 md:sticky md:top-6">
        <h3 className="text-sm font-medium">Looks like this</h3>
        {draft.onTwitch && (
          <Chat name="Twitch chat" icon={<FaTwitch className="size-4 text-[#9146FF]" aria-hidden />}>
            <p>
              <span className="font-medium">Alex</span>: !{name}
            </p>
            <div>
              <p className="text-muted-foreground flex items-center gap-1 text-xs">
                <Reply className="size-3 shrink-0" aria-hidden /> Replying to Alex
              </p>
              <p>
                <span className="font-medium">StreamWizard</span>: {answer}
              </p>
            </div>
          </Chat>
        )}
        {hasDiscord && draft.onDiscord && (
          <Chat name="Discord" icon={<FaDiscord className="size-4 text-[#5865F2]" aria-hidden />}>
            <p className="text-muted-foreground text-xs">Alex used /{name}</p>
            <div className="flex gap-3">
              <span className="bg-muted flex size-8 shrink-0 items-center justify-center rounded-full">
                <StreamWizardLogo width={22} height={22} aria-hidden />
              </span>
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 font-medium">
                  StreamWizard <Badge variant="secondary">App</Badge>
                </p>
                <p>{answer}</p>
              </div>
            </div>
          </Chat>
        )}
      </div>
    </section>
  );
}

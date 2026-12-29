import { Badge } from "@repo/ui";
import { builtinOf } from "@repo/commands/builtins";
import { defaultReply } from "@repo/workflows/catalog/discord-command";
import { Reply, Workflow } from "lucide-react";
import { FaDiscord } from "react-icons/fa";
import { StreamWizardLogo } from "@/components/shared/streamwizard-logo";
import { exampleOf, typedName } from "@/lib/commands/describe";
import type { CommandDraft } from "@/lib/commands/draft";
import type { CommandWorkflow } from "@repo/supabase/queries/commands/chat-commands";
import { ChatExample, ExampleSection, TwitchChatExample } from "./chat-example";

type CommandExampleProps = {
  draft: CommandDraft;
  hasDiscord: boolean;
  /** The one it starts, once there is one. */
  workflow: CommandWorkflow | undefined;
};

/** What the bot says by itself for the commands of the viewer queue. */
const QUEUE_ANSWERS: Record<string, string> = {
  "queue.join": "@Alex is in, number 5",
  "queue.leave": "@Alex left the queue",
  "queue.show": "Next: Anna, Ben, Chris and Dan | 14 people wait",
};
/** In Discord only the person who joins or leaves sees the answer. */
const QUEUE_ANSWERS_IN_DISCORD: Record<string, string> = {
  "queue.join": "You're in, number 5. You get a message when it's your turn.",
  "queue.leave": "You're out of the queue.",
};

/** What chat sees, with made-up people and numbers. */
export function CommandExample({ draft, hasDiscord, workflow }: CommandExampleProps) {
  const name = typedName(draft.name) || "command";
  const does = builtinOf(draft.builtin)?.does;
  // Everybody who joins or leaves in a few seconds gets one message together.
  const isForGroup = does === "queue.join" || does === "queue.leave";
  // What a workflow says is in the workflow.
  const isQuiet = draft.startsWorkflow && !workflow?.answers;
  const answer = (!draft.startsWorkflow && (QUEUE_ANSWERS[does ?? ""] ?? exampleOf(draft.answer, draft.builtin))) || <span className="text-muted-foreground">Your answer</span>;
  const onlyForThem = isQuiet ? defaultReply(name) : QUEUE_ANSWERS_IN_DISCORD[does ?? ""];
  return (
    <ExampleSection>
        {draft.onTwitch && (
          <TwitchChatExample>
            <p>
              <span className="font-medium">Alex</span>: !{name}
            </p>
            {!isQuiet && (
              <div>
                {!isForGroup && (
                  <p className="text-muted-foreground flex items-center gap-1 text-xs">
                    <Reply className="size-3 shrink-0" aria-hidden /> Replying to Alex
                  </p>
                )}
                <p>
                  <span className="font-medium">StreamWizard</span>: {answer}
                </p>
              </div>
            )}
          </TwitchChatExample>
        )}
        {hasDiscord && draft.onDiscord && (
          <ChatExample name="Discord" icon={<FaDiscord className="size-4 text-[#5865F2]" aria-hidden />}>
            <p className="text-muted-foreground text-xs">Alex used /{name}</p>
            <div className="flex gap-3">
              <span className="bg-muted flex size-8 shrink-0 items-center justify-center rounded-full">
                <StreamWizardLogo width={22} height={22} aria-hidden />
              </span>
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 font-medium">
                  StreamWizard <Badge variant="secondary">App</Badge>
                </p>
                <p>{onlyForThem ?? answer}</p>
                {onlyForThem && <p className="text-muted-foreground text-xs">Only Alex can see this</p>}
              </div>
            </div>
          </ChatExample>
        )}
        {draft.startsWorkflow && (
          <p className="bg-background flex items-start gap-2 rounded-lg border p-3 text-sm [overflow-wrap:anywhere]">
            <Workflow className="text-muted-foreground mt-0.5 size-4 shrink-0" aria-hidden />
            {workflow ? `Then "${workflow.name}" starts` : "Then your workflow starts"}
          </p>
        )}
    </ExampleSection>
  );
}

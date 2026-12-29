"use client";

import { useRouter } from "next/navigation";
import { Link2, type LucideIcon, Megaphone, Square, UserRoundPlus } from "lucide-react";
import { toast } from "sonner";
import { Card } from "@repo/ui";
import { createDiscordMessage } from "@/actions/discord/messages";
import { useActionTransition } from "@/hooks/use-action-transition";
import { requestOrFail } from "@/lib/actions/guard-request";
import { NEW_MESSAGE_IDS, startingPoint } from "@/lib/discord/messages/starting-points";
import { discordServerPath } from "@/lib/discord/pages";

type NewMessageId = (typeof NEW_MESSAGE_IDS)[number];

const ICONS: Record<NewMessageId, LucideIcon> = {
  links: Link2,
  roles: UserRoundPlus,
  announcement: Megaphone,
  blank: Square,
};

const TILE =
  "hover:bg-muted/50 focus-visible:ring-ring/50 flex h-full w-full items-start gap-3 rounded-xl p-4 text-left transition-colors outline-none focus-visible:ring-[3px] disabled:opacity-50";

/** What a new message starts from. Picking one makes it and opens it. Nothing goes to Discord. */
export function StartingPoints({ guildId }: { guildId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useActionTransition();

  function create(start: NewMessageId) {
    startTransition(async () => {
      const answer = await requestOrFail(
        () => createDiscordMessage({ guildId, start }),
        (error) => ({ success: false as const, error }),
        "StreamWizard didn't answer. Reload the page to see if the new message is there before you try again.",
      );
      if (answer.success) router.push(discordServerPath(guildId, `messages/${answer.id}`));
      else toast.error(answer.error, { duration: 10_000 });
    });
  }

  return (
    <ul className="grid gap-3 sm:grid-cols-2">
      {NEW_MESSAGE_IDS.map((id) => {
        const { label, description } = startingPoint(id);
        const Icon = ICONS[id];
        return (
          <li key={id}>
            <Card className="h-full p-0">
              <button type="button" disabled={pending} onClick={() => create(id)} className={TILE}>
                <Icon aria-hidden className="text-muted-foreground mt-0.5 size-4 shrink-0" />
                <span className="min-w-0" data-record="true">
                  <span className="block text-sm font-medium">{label}</span>
                  <span className="text-muted-foreground block text-sm">{description}</span>
                </span>
              </button>
            </Card>
          </li>
        );
      })}
    </ul>
  );
}

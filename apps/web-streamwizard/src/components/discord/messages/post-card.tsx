import { SquareArrowOutUpRight } from "lucide-react";
import { Button, Card } from "@repo/ui";
import type { MessageStatus } from "@/lib/discord/messages/design";

const TEXTS: Record<MessageStatus, { title: string; text: string }> = {
  draft: { title: "Not in Discord yet", text: "Nobody sees it until you post it." },
  partly: { title: "Only a part of it is in Discord", text: "Discord stopped halfway. Post it again and the bot finishes it." },
  posted: { title: "In Discord", text: "Discord shows it the way it's saved here." },
  changed: { title: "Changed since you posted it", text: "Discord still shows the last one you posted. Update it to show this one." },
};

interface PostCardProps {
  status: MessageStatus;
  /** Opens it in Discord. Null when it isn't there. */
  url: string | null;
  /** It goes to another channel than the one it is in now. */
  moves: boolean;
  unsaved: boolean;
  /** Why it can't be posted yet. */
  blocked: string | null;
  pending: boolean;
  onPost(): void;
}

/** What Discord shows of this message now, and the button that changes it. */
export function PostCard({ status, url, moves, unsaved, blocked, pending, onPost }: PostCardProps) {
  const { title, text } = TEXTS[status];
  const verb = status === "draft" || status === "partly" ? "post" : "update";
  const label = unsaved ? `Save and ${verb}` : verb === "post" ? "Post in Discord" : "Update in Discord";

  return (
    <Card className="gap-3 p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0" data-record="true">
          <p className="font-medium">{title}</p>
          <p className="text-muted-foreground text-sm">{moves ? "It moves: the bot posts it in the new channel and takes the old one away." : text}</p>
          {url && (
            <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-1.5 text-sm underline md:min-h-8">
              See it in Discord
              <SquareArrowOutUpRight aria-hidden className="h-3.5 w-3.5" />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          )}
        </div>
        <Button
          className="h-11 shrink-0 md:h-9"
          variant={status === "posted" && !unsaved ? "outline" : "default"}
          disabled={pending || blocked !== null}
          aria-describedby={blocked ? "post-blocked" : undefined}
          onClick={onPost}
        >
          {pending ? "One moment…" : label}
        </Button>
      </div>
      {blocked && (
        <p id="post-blocked" role="status" className="text-muted-foreground text-sm">
          {verb === "post" ? "Can't post it yet." : "Can't update it yet."} {blocked}
        </p>
      )}
    </Card>
  );
}

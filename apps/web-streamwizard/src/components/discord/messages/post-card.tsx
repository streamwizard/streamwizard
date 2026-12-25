import { SquareArrowOutUpRight } from "lucide-react";
import { Button, Card } from "@repo/ui";
import type { MessageStatus } from "@/lib/discord/messages/design";

interface PostTexts {
  title: string;
  text: string;
  /** On the button, also while something isn't saved. */
  button: string;
  saveFirst: string;
}

const POST = { button: "Post in Discord", saveFirst: "Save and post" };
const UPDATE = { button: "Update in Discord", saveFirst: "Save and update" };

const TEXTS: Record<MessageStatus, PostTexts> = {
  draft: { ...POST, title: "Not in Discord yet", text: "Nobody sees it until you post it." },
  partly: {
    title: "Only a part of it is in Discord",
    text: "Discord stopped halfway. Post the rest to finish it.",
    button: "Post the rest",
    saveFirst: "Save and post the rest",
  },
  posted: { ...UPDATE, title: "In Discord", text: "Discord shows it the way it's saved here." },
  changed: { ...UPDATE, title: "Changed since you posted it", text: "Discord still shows the last one you posted. Update it to show this one." },
};

/** Not posted, but its times are on: then people do see it. */
const TIMED: PostTexts = {
  ...POST,
  title: "Goes out by itself",
  text: "Only at the times below. Post it if you also want it in Discord now.",
};

interface PostCardProps {
  status: MessageStatus;
  /** One of its times is on. */
  timed: boolean;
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
export function PostCard({ status, timed, url, moves, unsaved, blocked, pending, onPost }: PostCardProps) {
  const { title, text, button, saveFirst } = status === "draft" && timed ? TIMED : TEXTS[status];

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
          {pending ? "One moment…" : unsaved ? saveFirst : button}
        </Button>
      </div>
      {blocked && (
        <p id="post-blocked" role="status" className="text-muted-foreground text-sm">
          {status === "draft" || status === "partly" ? "Can't post it yet." : "Can't update it yet."} {blocked}
        </p>
      )}
    </Card>
  );
}

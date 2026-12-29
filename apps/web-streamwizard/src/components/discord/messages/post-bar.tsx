"use client";

import { useState } from "react";
import { SquareArrowOutUpRight } from "lucide-react";
import { Button } from "@repo/ui";
import { CARD_BOTTOM } from "@/components/discord/parts/settings-form-frame";
import type { SettingsForm } from "@/components/discord/parts/use-settings-form";
import type { MessageStatus } from "@/lib/discord/messages/design";
import { cn } from "@/lib/utils";

interface PostTexts {
  title: string;
  text: string;
  button: string;
}

const TEXTS: Record<MessageStatus, PostTexts> = {
  draft: { title: "Not in Discord yet", text: "Nobody sees it until you post it.", button: "Post in Discord" },
  partly: { title: "Only a part of it is in Discord", text: "Discord stopped halfway. Post the rest to finish it.", button: "Post the rest" },
  posted: { title: "In Discord", text: "Discord shows it the way it is here.", button: "Update in Discord" },
  changed: { title: "Changed since you posted it", text: "Discord still shows the old one.", button: "Update in Discord" },
};

/** Not posted, but its times are on: then people do see it. */
const TIMED: PostTexts = { ...TEXTS.draft, title: "Goes out by itself", text: "Only at the times below. Post it if you also want it in Discord now." };

interface PostBarProps {
  form: Pick<SettingsForm<object>, "dirty" | "pending" | "save" | "reset"> & { post(): void };
  status: MessageStatus;
  /** One of its times is on. */
  timed?: boolean;
  /** Opens it in Discord. Null when it isn't there. */
  url: string | null;
  /** It goes to another channel than the one it is in now. */
  moves: boolean;
  /** Why it can't be posted yet. */
  blocked: string | null;
}

/**
 * The one bar under something the bot posts, as the bottom of the card it is
 * in: what Discord shows of it now, and the button that changes that. Posting
 * saves too, so saving alone is the quiet button. Only when it goes out by
 * itself is saving what they came to do.
 */
export function PostBar({ form, status, timed = false, url, moves, blocked }: PostBarProps) {
  const [asked, setAsked] = useState(false);
  const { dirty, pending } = form;
  const byItself = timed && status === "draft";
  const { title, text, button } = byItself ? TIMED : TEXTS[status === "posted" && dirty ? "changed" : status];
  const missing = asked ? blocked : null;
  const nothingNew = status === "posted" && !dirty;

  const press = () => {
    setAsked(blocked !== null);
    if (!blocked) form.post();
  };

  return (
    <div
      className={cn("flex flex-wrap items-center justify-end gap-x-2 gap-y-2 border-t", CARD_BOTTOM)}
    >
      <div className="min-w-0 flex-1 basis-60" data-record="true">
        <div className="flex flex-wrap items-center gap-x-3">
          <p className="text-sm font-medium">{title}</p>
          {url && (
            <a href={url} target="_blank" rel="noopener noreferrer" className={cn("inline-flex min-h-11 items-center gap-1.5 text-sm underline sm:min-h-0", dirty && "max-sm:hidden")}>
              See it in Discord
              <SquareArrowOutUpRight aria-hidden className="h-3.5 w-3.5" />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          )}
        </div>
        {/* A phone has no room to spare: there it only says what somebody has to know before they press. */}
        <p id="post-hint" role="status" className={cn("text-sm", missing ? "text-amber-800 dark:text-amber-400" : "text-muted-foreground", !missing && !moves && "max-sm:sr-only")}>
          {missing ?? (moves ? "The bot posts it in the new channel and takes the old one away." : text)}
        </p>
      </div>
      <div className="flex flex-wrap gap-2 max-sm:w-full">
        {dirty && (
          <>
            <Button type="button" variant="ghost" className="h-11 max-sm:flex-1 md:h-9" disabled={pending} onClick={form.reset}>
              Discard
            </Button>
            <Button type="button" variant={byItself ? "default" : "outline"} className="h-11 max-sm:flex-1 md:h-9" disabled={pending} onClick={form.save}>
              {timed ? "Save" : "Save for later"}
            </Button>
          </>
        )}
        <Button
          type="button"
          variant={nothingNew || byItself ? "outline" : "default"}
          className="h-11 max-sm:w-full md:h-9"
          disabled={pending}
          aria-describedby="post-hint"
          onClick={press}
        >
          {pending ? "One moment…" : button}
        </Button>
      </div>
    </div>
  );
}

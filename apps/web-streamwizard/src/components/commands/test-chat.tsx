"use client";

import { Button, cn, IconButton } from "@repo/ui";
import { ExternalLink, MessageCircle, X } from "lucide-react";
import { useTheme } from "next-themes";
import { useState } from "react";

/** The streamer's own Twitch chat, to try a command without leaving the page. Nothing of Twitch loads before the first click. */
export function TestChat({ login }: { login: string }) {
  const { resolvedTheme } = useTheme();
  const [isOpen, setIsOpen] = useState(false);
  // It stays loaded when it is closed, so the messages are still there.
  const [embedUrl, setEmbedUrl] = useState<string | null>(null);

  const open = () => {
    // Twitch only shows the chat on the site that is named here.
    setEmbedUrl(`https://www.twitch.tv/embed/${login}/chat?parent=${window.location.hostname}${resolvedTheme === "light" ? "" : "&darkpopout"}`);
    setIsOpen(true);
  };

  return (
    <>
      {!isOpen && (
        <Button
          size="icon"
          className="fixed right-4 bottom-[calc(1rem+var(--cookie-banner-space,0px))] z-20 size-14 rounded-full shadow-lg group-has-data-selection-bar/commands:max-md:hidden sm:right-8 sm:bottom-[calc(2rem+var(--cookie-banner-space,0px))]"
          aria-label="Test in your Twitch chat"
          title="Test in your Twitch chat"
          onClick={embedUrl ? () => setIsOpen(true) : open}
        >
          <MessageCircle className="size-6" aria-hidden />
        </Button>
      )}
      {embedUrl && (
        <section
          aria-label="Your Twitch chat"
          className={cn(
            "bg-popover text-popover-foreground fixed inset-0 z-40 flex flex-col overflow-hidden shadow-2xl sm:inset-auto sm:right-8 sm:bottom-8 sm:h-[min(38rem,calc(100dvh-4rem))] sm:w-96 sm:rounded-xl sm:border",
            !isOpen && "hidden",
          )}
        >
          <div className="flex items-center gap-1 border-b py-1 pr-1 pl-4">
            <div className="mr-auto min-w-0">
              <h2 className="text-sm font-medium">Your Twitch chat</h2>
              <p className="text-muted-foreground text-xs">This is your real chat. Viewers see it too.</p>
            </div>
            <IconButton asChild variant="ghost" label="Open in a new window">
              <a href={`https://www.twitch.tv/popout/${login}/chat`} target="_blank" rel="noreferrer">
                <ExternalLink />
              </a>
            </IconButton>
            <IconButton variant="ghost" label="Close chat" onClick={() => setIsOpen(false)}>
              <X />
            </IconButton>
          </div>
          <iframe src={embedUrl} title="Your Twitch chat" className="min-h-0 w-full flex-1" />
          <p className="text-muted-foreground border-t px-4 py-2 text-xs">Can&apos;t log in here? Your browser may block it. Open the chat in a new window instead.</p>
        </section>
      )}
    </>
  );
}

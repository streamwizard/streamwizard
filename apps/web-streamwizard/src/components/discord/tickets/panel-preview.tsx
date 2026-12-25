"use client";

import { ChevronDown } from "lucide-react";
import { TICKET_PANEL_VARIABLES } from "@repo/discord-message";
import { emojiForDisplay } from "@repo/schemas/discord-emoji";
import { DISCORD, DiscordMessageFrame, RichTextView } from "@repo/ui/message-builder";
import { DISCORD_BOT } from "@/components/discord/parts/components-preview";
import { MENU_TEXT } from "@/lib/discord/tickets/panel";
import type { TicketPanelForm } from "@/schemas/discord/tickets";

export interface PreviewSubject {
  name: string;
  emoji: string | null;
}

interface PanelPreviewProps {
  panel: Pick<TicketPanelForm, "title" | "text" | "buttonLabel" | "buttonEmoji" | "layout">;
  /** The ones people can pick on it. */
  subjects: readonly PreviewSubject[];
}

function Button({ emoji, label }: { emoji: string | null; label: string }) {
  const shown = emojiForDisplay(emoji);
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 rounded px-4 py-1.5 text-sm font-medium text-white" style={{ backgroundColor: DISCORD.blurple }}>
      {shown && <span aria-hidden>{shown}</span>}
      <span className="truncate">{label}</span>
    </span>
  );
}

/** The panel as it stands in the channel. */
export function PanelPreview({ panel, subjects }: PanelPreviewProps) {
  // With one subject there is nothing to pick, so the bot shows the one button.
  const layout = subjects.length < 2 ? "button" : panel.layout;
  return (
    <figure className="space-y-2">
      <figcaption className="text-muted-foreground text-xs" data-record="true">
        What it looks like in Discord
      </figcaption>
      <DiscordMessageFrame bot={DISCORD_BOT}>
        <div className="max-w-md space-y-2 rounded border-l-4 p-3" style={{ backgroundColor: DISCORD.embed, borderColor: DISCORD.blurple }}>
          <p className="font-semibold break-words" style={{ color: DISCORD.heading }}>
            <RichTextView text={panel.title} variables={TICKET_PANEL_VARIABLES} />
          </p>
          {panel.text && (
            <p className="text-sm break-words whitespace-pre-wrap">
              <RichTextView text={panel.text} variables={TICKET_PANEL_VARIABLES} />
            </p>
          )}
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          {layout === "button" && <Button emoji={panel.buttonEmoji} label={panel.buttonLabel} />}
          {layout === "buttons" && subjects.map(({ name, emoji }, index) => <Button key={index} emoji={emoji} label={name} />)}
          {layout === "menu" && (
            <span className="flex w-full max-w-sm items-center justify-between rounded border px-3 py-2 text-sm" style={{ backgroundColor: DISCORD.code, borderColor: DISCORD.code, color: DISCORD.muted }}>
              {MENU_TEXT}
              <ChevronDown aria-hidden className="size-4" />
            </span>
          )}
        </div>
      </DiscordMessageFrame>
    </figure>
  );
}

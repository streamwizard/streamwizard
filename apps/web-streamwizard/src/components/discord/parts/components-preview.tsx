"use client";

import type { ReactNode } from "react";
import { ChevronRight, SquareArrowOutUpRight } from "lucide-react";
import type { DiscordButton, DiscordCollapsible, DiscordMediaGallery, DiscordMessageComponent, DiscordSection } from "@repo/discord-api";
import type { ComponentsPayload } from "@repo/discord-message";
import { DISCORD, DiscordMessageFrame, RichTextView, toHex } from "@repo/ui/message-builder";
import { cn } from "@/lib/utils";

/** The bot as people see it next to its messages. */
export const DISCORD_BOT = { name: "StreamWizard", avatarUrl: "/deck-icon-192.png" };

/** Discord's own numbers for the look of a button. */
const BUTTON_COLORS: Record<number, string> = { 1: DISCORD.blurple, 2: "#4e5058", 3: "#248046", 4: "#da373c", 5: "#4e5058" };
const HEADINGS = ["text-2xl font-bold", "text-xl font-bold", "text-base font-semibold"];

interface ComponentsPreviewProps {
  /** What the builder of the message returns, as it goes to Discord. */
  payload: Pick<ComponentsPayload, "components">;
  /** The names of the roles it mentions, by id. */
  roleNames?: Readonly<Record<string, string>>;
}

/**
 * A finished new-style message as Discord shows it. It holds only what the
 * payload holds. A link opens in a new tab, any other button does nothing.
 */
export function ComponentsPreview({ payload, roleNames = {} }: ComponentsPreviewProps) {
  return (
    <DiscordMessageFrame bot={DISCORD_BOT}>
      <Parts components={payload.components} roleNames={roleNames} />
    </DiscordMessageFrame>
  );
}

type RoleNames = Readonly<Record<string, string>>;

function Parts({ components, roleNames }: { components: readonly DiscordMessageComponent[]; roleNames: RoleNames }) {
  return (
    <div className="space-y-2">
      {components.map((component, index) => (
        <Part key={index} component={component} roleNames={roleNames} />
      ))}
    </div>
  );
}

function Part({ component, roleNames }: { component: DiscordMessageComponent; roleNames: RoleNames }) {
  switch (component.type) {
    case 1:
      return (
        <div className="flex flex-wrap gap-2">
          {component.components.map((button, index) => (
            <PreviewButton key={index} button={button} />
          ))}
        </div>
      );
    case 9:
      return <Section section={component} roleNames={roleNames} />;
    case 10:
      return <MessageText text={component.content} roleNames={roleNames} />;
    case 12:
      return <Gallery items={component.items} />;
    case 14:
      return <hr className={component.spacing === 2 ? "my-4" : "my-2"} style={{ borderColor: component.divider === false ? "transparent" : DISCORD.line }} />;
    case 17:
      return (
        <div
          className="max-w-xl rounded-lg border border-l-4 p-3 sm:p-4"
          style={{
            backgroundColor: DISCORD.embed,
            borderColor: DISCORD.line,
            borderLeftColor: component.accent_color === undefined ? DISCORD.line : toHex(component.accent_color),
          }}
        >
          <Parts components={component.components} roleNames={roleNames} />
        </div>
      );
    case 24:
      return <Foldout items={component.items} roleNames={roleNames} />;
  }
}

const HEADING = /^(#{1,3}) (.*)$/;
const PING = /^(?:@(?:everyone|here)|<@&(\d+)>)$/;

/** Text with Discord's Markdown, line by line: a heading is a line of its own. */
export function MessageText({ text, roleNames = {} }: { text: string; roleNames?: RoleNames }) {
  const ping = PING.exec(text);
  if (ping) {
    return (
      <p>
        <span className="rounded px-0.5 font-medium" style={{ backgroundColor: "rgba(88,101,242,0.3)", color: "#c9cdfb" }}>
          {ping[1] ? `@${roleNames[ping[1]] ?? "role"}` : text}
        </span>
      </p>
    );
  }
  return (
    <div className="leading-[1.375] [overflow-wrap:anywhere]">
      {text.split("\n").map((line, index) => {
        const heading = HEADING.exec(line);
        return (
          <p key={index} className={cn("min-h-[1.375em]", heading && HEADINGS[(heading[1]?.length ?? 1) - 1])} style={heading ? { color: DISCORD.heading } : undefined}>
            <RichTextView text={withoutEscapes(heading?.[2] ?? line)} variables={[]} />
          </p>
        );
      })}
    </div>
  );
}

/** Discord hides the backslash in front of a character that would style the text. */
const withoutEscapes = (text: string): string => text.replace(/\\([^\w\s]|_)/g, "$1");

function PreviewButton({ button }: { button: DiscordButton }) {
  const look = {
    className: "inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-[3px] px-4 py-1 text-sm font-medium text-white",
    style: { backgroundColor: BUTTON_COLORS[button.style] },
  };
  if (!("url" in button)) return <span {...look}>{button.label}</span>;
  return (
    <a {...look} href={button.url} target="_blank" rel="noopener noreferrer">
      <span className="min-w-0 truncate">{button.label}</span>
      <SquareArrowOutUpRight aria-hidden className="size-3.5 shrink-0" />
      <span className="sr-only">, opens in a new tab</span>
    </a>
  );
}

function Section({ section, roleNames }: { section: DiscordSection; roleNames: RoleNames }) {
  const { accessory } = section;
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0 flex-1">
        <Parts components={section.components} roleNames={roleNames} />
      </div>
      {accessory.type === 11 ? (
        <Picture {...accessory} className="size-16 shrink-0 rounded-lg object-cover sm:size-[85px]" />
      ) : (
        <PreviewButton button={accessory} />
      )}
    </div>
  );
}

function Gallery({ items }: Pick<DiscordMediaGallery, "items">) {
  return (
    <div className={cn("grid gap-1 overflow-hidden rounded-lg", items.length > 1 && "grid-cols-2")}>
      {items.map((item, index) => (
        <Picture key={index} {...item} className="max-h-80 w-full object-contain object-left" />
      ))}
    </div>
  );
}

function Picture({ media, description, className }: DiscordMediaGallery["items"][number] & { className: string }) {
  // eslint-disable-next-line @next/next/no-img-element -- the address the bot sends to Discord
  return <img src={media.url} alt={description ?? ""} className={className} />;
}

function Foldout({ items, roleNames }: Pick<DiscordCollapsible, "items"> & { roleNames: RoleNames }) {
  return (
    <div>
      {items.map((item, index) => (
        <FoldoutItem key={index} label={item.label} description={item.description} expanded={item.expanded}>
          <Parts components={item.components} roleNames={roleNames} />
        </FoldoutItem>
      ))}
    </div>
  );
}

function FoldoutItem({ label, description, expanded, children }: { label: string; description?: string; expanded?: boolean; children: ReactNode }) {
  return (
    <details open={expanded} className="group/foldout border-t py-2 first:border-t-0" style={{ borderColor: DISCORD.line }}>
      <summary className="flex cursor-pointer list-none items-start gap-2 rounded outline-none focus-visible:ring-2 focus-visible:ring-[#5865f2] [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium" style={{ color: DISCORD.heading }}>
            {label}
          </span>
          {description && (
            <span className="line-clamp-2 text-xs" style={{ color: DISCORD.muted }}>
              {description}
            </span>
          )}
        </span>
        <ChevronRight aria-hidden className="size-5 shrink-0 transition-transform group-open/foldout:rotate-90 motion-reduce:transition-none" />
      </summary>
      <div className="mt-1.5">{children}</div>
    </details>
  );
}

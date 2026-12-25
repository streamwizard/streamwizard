"use client";

import type { ChannelKind } from "@repo/ui/components/discord/channel-kind";
import { POST_CHANNELS } from "@/lib/discord/picker-options";
import { ListPicker, type ListPickerProps } from "./list-picker";

/** A channel or category of the server. Left alone it offers the channels the bot can post in. */
export function ChannelPicker({ kinds = POST_CHANNELS, ...props }: ListPickerProps & { kinds?: readonly ChannelKind[] }) {
  const [what, many] = kinds.every((kind) => kind === "category") ? ["category", "categories"] : ["channel", "channels"];
  return (
    <ListPicker
      placeholder={`Pick a ${what}`}
      {...props}
      what={what}
      many={many}
      pick={({ channels }) => channels.filter(({ kind }) => kinds.includes(kind))}
      empty={`No ${what} by that name. The bot has to be able to see it.`}
      missing={`This ${what} was deleted, or the bot can't see it any more. Pick another one.`}
    />
  );
}

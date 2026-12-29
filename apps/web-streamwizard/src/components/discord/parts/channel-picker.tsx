"use client";

import { useState } from "react";
import type { ChannelKind } from "@repo/ui/components/discord/channel-kind";
import { type ChannelOption, POST_CHANNELS } from "@/lib/discord/picker-options";
import { cn } from "@/lib/utils";
import { ListPicker, type ListPickerProps } from "./list-picker";
import { MakeChannel, type NewChannelFor } from "./make-channel";

interface ChannelPickerProps extends ListPickerProps {
  kinds?: readonly ChannelKind[];
  /** Offers to make a text channel for this, when theirs isn't there yet. */
  create?: NewChannelFor;
  /** The button to make one is next to it, where there is room. */
  inline?: boolean;
}

/** A channel or category of the server. Left alone it offers the channels the bot can post in. */
export function ChannelPicker({ kinds = POST_CHANNELS, create, inline = false, ...props }: ChannelPickerProps) {
  const [what, many] = kinds.every((kind) => kind === "category") ? ["category", "categories"] : ["channel", "channels"];
  // Until Discord's new list is here, it would count as deleted.
  const [made, setMade] = useState<ChannelOption | null>(null);
  const picker = (
    <ListPicker
      placeholder={`Pick a ${what}`}
      {...props}
      what={what}
      many={many}
      pick={({ channels }) => {
        const listed = made && !channels.some(({ value }) => value === made.value) ? [...channels, made] : channels;
        return listed.filter(({ kind }) => kinds.includes(kind));
      }}
      empty={`No ${what} by that name. The bot has to be able to see it.`}
      missing={`This ${what} was deleted, or the bot can't see it any more. Pick another one.`}
    />
  );
  if (!create) return picker;
  return (
    <div className={cn("w-full min-w-0", inline ? "sm:flex sm:items-start sm:gap-5 md:[&>button]:mt-0.5" : "space-y-1")}>
      <div className={cn(inline && "min-w-0 sm:w-72")}>{picker}</div>
      <MakeChannel
        {...create}
        disabled={props.disabled}
        onMade={({ id, name }) => {
          setMade({ value: id, label: `#${name}`, kind: "text" });
          props.onChange(id);
        }}
      />
    </div>
  );
}

"use client";

import { Suspense } from "react";
import { Switch } from "@repo/ui";
import { SettingRow } from "@repo/ui/components/discord/setting-row";
import { useServerOptions } from "./server-options";

interface FollowersSwitchProps {
  id: string;
  /** The channel picked in the same form. */
  channelId: string | null;
  checked: boolean;
  disabled?: boolean;
  /** Which posts are published, for this form. */
  hint: string;
  onChange(checked: boolean): void;
}

/**
 * Whether the bot publishes what it posts in an announcement channel. Shown for
 * those only: other channels have no followers, and there the setting does nothing.
 */
export function FollowersSwitch(props: FollowersSwitchProps) {
  return (
    <Suspense fallback={null}>
      <ForAnnouncements {...props} />
    </Suspense>
  );
}

function ForAnnouncements({ id, channelId, checked, disabled, hint, onChange }: FollowersSwitchProps) {
  const options = useServerOptions();
  const channel = options.status === "ready" ? options.channels.find(({ value }) => value === channelId) : undefined;
  if (channel?.kind !== "announcement") return null;
  return (
    <SettingRow htmlFor={id} label="Also send to servers that follow this channel" hint={`${hint} Discord lets about 10 an hour through; the rest are only in your own channel.`}>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </SettingRow>
  );
}

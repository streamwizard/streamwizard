"use client";

import { useId } from "react";
import { ChevronDown } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger, Label, RadioGroup, RadioGroupItem } from "@repo/ui";
import { STREAM_VARIABLES } from "@repo/discord-message";
import type { AlertOnEnd } from "@repo/supabase/queries/discord/servers/alerts";
import { ChannelPicker } from "@/components/discord/parts/channel-picker";
import { FollowersSwitch } from "@/components/discord/parts/followers-switch";
import type { SettingsForm } from "@/components/discord/parts/use-settings-form";
import { VariableText } from "@/components/discord/parts/variable-text";
import { type AlertChannel, type AlertDraft, hasMoreOptions } from "@/lib/discord/alerts/alert";
import { ALERT_TEXT_MAX } from "@/schemas/discord/alerts";
import { AlertPreview } from "./alert-preview";
import { PingPicker } from "./ping-picker";
import { SendTest } from "./send-test";

const AFTER_THE_STREAM: Record<AlertOnEnd, string> = {
  update: "Change it to say the stream is over",
  delete: "Delete it, about 12 minutes later",
  keep: "Leave it as it is",
};

interface AlertFieldsProps {
  guildId: string;
  channel: AlertChannel;
  form: Pick<SettingsForm<AlertDraft>, "draft" | "change" | "pending">;
}

/** Everything one alert can be set to, and the post that comes out of it. The same for every channel. */
export function AlertFields({ guildId, channel, form: { draft, change, pending } }: AlertFieldsProps) {
  const id = useId();

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <Label htmlFor={`${id}-channel`}>Discord channel</Label>
        <ChannelPicker id={`${id}-channel`} value={draft.channelId} disabled={pending} create={{ guildId, name: "live", feature: "alerts" }} onChange={(channelId) => change({ channelId })} />
        <FollowersSwitch
          id={`${id}-followers`}
          channelId={draft.channelId}
          checked={draft.sendToFollowers}
          disabled={pending}
          hint="They get the alert when the stream starts."
          onChange={(sendToFollowers) => change({ sendToFollowers })}
        />
      </div>

      <Collapsible defaultOpen={hasMoreOptions(draft)}>
        <CollapsibleTrigger className="group text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 flex min-h-11 items-center gap-1 rounded text-sm outline-none focus-visible:ring-[3px] md:min-h-8">
          <ChevronDown aria-hidden className="h-4 w-4 transition-transform group-data-[state=closed]:-rotate-90 motion-reduce:transition-none" /> More options
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-3 space-y-5">
          <VariableText
            id={`${id}-text`}
            label="Text above the alert"
            value={draft.text}
            onChange={(text) => change({ text })}
            variables={STREAM_VARIABLES}
            max={ALERT_TEXT_MAX}
            placeholder="{streamer} is live, come say hi!"
            hint="Leave it empty for just the alert. A ping in this text doesn't work, so pick who to ping below."
            disabled={pending}
          />
          <div className="space-y-2">
            <Label htmlFor={`${id}-ping`}>Who gets a ping</Label>
            <PingPicker id={`${id}-ping`} value={draft.ping} disabled={pending} onChange={(ping) => change({ ping })} />
            <p className="text-muted-foreground text-sm" data-record="true">
              Once, when the stream starts. Changing the post later pings nobody.
            </p>
          </div>
          <div className="space-y-2">
            <Label id={`${id}-end`}>When the stream is over</Label>
            <RadioGroup
              aria-labelledby={`${id}-end`}
              value={draft.onEnd}
              disabled={pending}
              onValueChange={(value) => change({ onEnd: value as AlertOnEnd })}
              className="gap-1"
            >
              {Object.entries(AFTER_THE_STREAM).map(([value, label]) => (
                <div key={value} className="flex items-center gap-3">
                  <RadioGroupItem id={`${id}-end-${value}`} value={value} />
                  <Label htmlFor={`${id}-end-${value}`} className="min-h-11 flex-1 cursor-pointer font-normal md:min-h-8">
                    {label}
                  </Label>
                </div>
              ))}
            </RadioGroup>
            <p className="text-muted-foreground text-sm" data-record="true">
              During the stream the post keeps up with the title, the category and the picture by itself.
            </p>
          </div>
        </CollapsibleContent>
      </Collapsible>

      <AlertPreview channel={channel} text={draft.text} ping={draft.ping} />
      <SendTest guildId={guildId} broadcasterId={channel.broadcasterId} draft={draft} />
    </div>
  );
}

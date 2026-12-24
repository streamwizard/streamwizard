"use client";

import { Card } from "@repo/ui";
import { STREAM_VARIABLES } from "@repo/discord-message";
import { buildRecap } from "@repo/discord-message/recap";
import { SettingRow } from "@repo/ui/components/discord/setting-row";
import { saveDiscordRecap } from "@/actions/discord/clips";
import { ChannelPicker } from "@/components/discord/parts/channel-picker";
import { ComponentsPreview } from "@/components/discord/parts/components-preview";
import { SettingsFormFrame } from "@/components/discord/parts/settings-form-frame";
import { useSettingsForm } from "@/components/discord/parts/use-settings-form";
import { VariableText } from "@/components/discord/parts/variable-text";
import { exampleRecap, type PreviewChannel } from "@/lib/discord/clips/examples";
import { POST_TEXT_MAX, recapSchema } from "@/schemas/discord/clips";
import { PreviewFigure } from "./preview-figure";

interface RecapFormProps {
  guildId: string;
  saved: { channelId: string | null; text: string };
  channel: PreviewChannel;
  /** Nothing was ever set up, so saving also switches it on. */
  switchesOn: boolean;
}

/** Where the recap goes and what stands above it, with a made-up one below. */
export function RecapForm({ guildId, saved, channel, switchesOn }: RecapFormProps) {
  const input = (draft: RecapFormProps["saved"]) => ({ guildId, channelId: draft.channelId ?? "", text: draft.text });
  const form = useSettingsForm({
    saved,
    save: (draft) => saveDiscordRecap(input(draft)),
    check: (draft) => recapSchema.safeParse(input(draft)).error?.issues[0]?.message ?? null,
    done: switchesOn ? "Saved. Your next stream gets a recap." : "Saved.",
  });
  const { draft, change, pending } = form;
  const example = buildRecap({ ...exampleRecap(channel), text: draft.text });

  return (
    <Card className="gap-0 p-4">
      <SettingsFormFrame form={form} saveLabel={switchesOn ? "Save and switch on" : undefined}>
        <div className="space-y-5">
          <SettingRow htmlFor="recap-channel" label="Channel" hint="Where the bot posts it.">
            <ChannelPicker id="recap-channel" value={draft.channelId} disabled={pending} onChange={(channelId) => change({ channelId })} />
          </SettingRow>
          <VariableText
            id="recap-text"
            label="Text above the recap"
            value={draft.text}
            onChange={(text) => change({ text })}
            variables={STREAM_VARIABLES}
            max={POST_TEXT_MAX}
            placeholder="Thanks for watching!"
            hint="Leave it empty for just the recap. It never pings anyone."
            disabled={pending}
          />
          {example && (
            <PreviewFigure caption="What it looks like in Discord, with made-up numbers. What we don't know about a stream is left out.">
              <ComponentsPreview payload={example} />
            </PreviewFigure>
          )}
        </div>
      </SettingsFormFrame>
    </Card>
  );
}

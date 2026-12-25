"use client";

import { Trash2 } from "lucide-react";
import { Button, Input, Label, NativeSelect, NativeSelectOption } from "@repo/ui";
import { addDiscordStatChannel, deleteDiscordStatChannel, saveDiscordStatChannel } from "@/actions/discord/stats";
import { ChannelPicker } from "@/components/discord/parts/channel-picker";
import { SettingsFormFrame } from "@/components/discord/parts/settings-form-frame";
import { useSettingsForm } from "@/components/discord/parts/use-settings-form";
import { ConfirmButton } from "@/components/discord/rooms/confirm-button";
import { STAT_KINDS, STAT_TEXT_MAX, statKind, statName } from "@/lib/discord/voice/stat-text";
import { newStatChannelSchema, type StatChannelForm, statChannelSchema } from "@/schemas/discord/stats";
import type { StatRow } from "@/server/discord/voice/page-data";

interface StatFormProps {
  guildId: string;
  /** Null for a new one. */
  stat: StatRow | null;
  /** The feature is off, and saving the first channel switches it on. */
  switchesOn?: boolean;
  /** Closes the form of a new one. */
  onDone?: () => void;
  /** There is none yet, so this form can't be closed. */
  isFirst?: boolean;
}

interface Draft extends StatChannelForm {
  channelId: string | null;
}

const START = STAT_KINDS[0];
const NEW_STAT: Draft = { channelId: null, kind: START.kind, ...START.start };

/** One channel with a number in its name: which channel, which number, and the text around it. */
export function StatForm({ guildId, stat, switchesOn = false, onDone, isFirst = false }: StatFormProps) {
  const newInput = ({ channelId, ...draft }: Draft) => ({ guildId, ...draft, channelId: channelId ?? "" });
  const changedInput = (statId: string, { kind, before, after }: Draft) => ({ guildId, statId, kind, before, after });
  const form = useSettingsForm<Draft>({
    saved: stat ? { channelId: stat.channelId, ...stat.saved } : NEW_STAT,
    save: (draft) => (stat ? saveDiscordStatChannel(changedInput(stat.id, draft)) : addDiscordStatChannel(newInput(draft))),
    check: (draft) => (stat ? statChannelSchema.safeParse(changedInput(stat.id, draft)) : newStatChannelSchema.safeParse(newInput(draft))).error?.issues[0]?.message ?? null,
    done: "Saved. The name changes within about ten minutes.",
    onSaved: onDone,
  });
  const { draft, change, pending } = form;
  const id = (field: string) => `stat-${stat?.id ?? "new"}-${field}`;
  const sample = statKind(draft.kind)?.sample ?? "";

  function pickKind(value: string) {
    const [before, after] = [statKind(draft.kind), statKind(value)];
    if (!after) return;
    // Their own text stays. One that only names the old number doesn't fit the new one.
    const isUntouched = draft.before === before?.start.before && draft.after === before.start.after;
    change({ kind: after.kind, ...(isUntouched && after.start) });
  }

  return (
    <SettingsFormFrame form={form} saveLabel={switchesOn ? "Save and switch on" : undefined}>
      <div className="space-y-5">
        {stat ? (
          <p className="text-muted-foreground text-sm">For another channel, stop showing it here and add the new one.</p>
        ) : (
          <div className="space-y-2">
            <Label htmlFor={id("channel")}>Voice channel</Label>
            <ChannelPicker id={id("channel")} kinds={["voice"]} value={draft.channelId} placeholder="Pick a voice channel" disabled={pending} onChange={(channelId) => change({ channelId })} />
            <p className="text-muted-foreground text-xs">Make an empty one in Discord first. The bot changes its name, and needs View Channel, Connect and Manage Channels there.</p>
          </div>
        )}
        <div className="space-y-2">
          <Label htmlFor={id("kind")}>What it shows</Label>
          <NativeSelect id={id("kind")} value={draft.kind} disabled={pending} onChange={(event) => pickKind(event.target.value)}>
            {STAT_KINDS.map(({ kind, label }) => (
              <NativeSelectOption key={kind} value={kind}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor={id("before")}>Text in front</Label>
            <Input id={id("before")} value={draft.before} maxLength={STAT_TEXT_MAX} disabled={pending} onChange={(event) => change({ before: event.target.value })} />
          </div>
          <div className="space-y-2">
            <Label htmlFor={id("after")}>Text behind</Label>
            <Input id={id("after")} value={draft.after} maxLength={STAT_TEXT_MAX} disabled={pending} onChange={(event) => change({ after: event.target.value })} />
          </div>
        </div>
        <p className="text-muted-foreground text-xs break-words" data-record="true">
          The channel is then called: <span className="text-foreground font-medium">{statName(draft, sample)}</span>
        </p>
        <div className="flex flex-wrap justify-end gap-2 empty:hidden">
          {onDone && !isFirst && (
            <Button type="button" size="sm" variant="ghost" className="h-11 md:h-8" disabled={pending} onClick={() => form.requestLeave(onDone)}>
              Cancel
            </Button>
          )}
          {stat && (
            <ConfirmButton
              label="Stop showing it"
              icon={<Trash2 aria-hidden />}
              title="Stop showing this number?"
              description="The channel stays in Discord with the name it has now. You can rename or delete it there."
              action={() => deleteDiscordStatChannel({ guildId, statId: stat.id })}
              done="The bot leaves that channel alone now."
              lostAnswer="StreamWizard didn't answer. Reload the page to see if it's gone before you try again."
              disabled={pending}
            />
          )}
        </div>
      </div>
    </SettingsFormFrame>
  );
}

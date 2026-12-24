"use client";

import { addDiscordAlert, saveDiscordAlert } from "@/actions/discord/alerts";
import { ProblemList } from "@/components/discord/parts/problem-list";
import { SettingsFormFrame } from "@/components/discord/parts/settings-form-frame";
import { useSettingsForm } from "@/components/discord/parts/use-settings-form";
import { Button } from "@repo/ui";
import { type AlertChannel, type AlertDraft, NEW_ALERT, newAlertSaved, type SavedAlert } from "@/lib/discord/alerts/alert";
import { addAlertSchema, saveAlertSchema } from "@/schemas/discord/alerts";
import { AlertFields } from "./alert-fields";
import { RemoveAlert } from "./remove-alert";

const filled = (draft: AlertDraft) => ({ ...draft, channelId: draft.channelId ?? "" });

/** An alert that is there already. */
export function SavedAlertForm({ guildId, alert, isLast }: { guildId: string; alert: SavedAlert; isLast: boolean }) {
  const input = (draft: AlertDraft) => ({ guildId, alertId: alert.id, ...filled(draft) });
  const form = useSettingsForm<AlertDraft>({
    saved: alert.draft,
    save: (draft) => saveDiscordAlert(input(draft)),
    check: (draft) => saveAlertSchema.safeParse(input(draft)).error?.issues[0]?.message ?? null,
    done: "Saved. The next alert goes out like this.",
  });
  return (
    <SettingsFormFrame form={form}>
      <ProblemList problems={alert.problems} />
      <AlertFields guildId={guildId} channel={alert.channel} form={form} />
      <RemoveAlert guildId={guildId} alert={alert} isLast={isLast} />
    </SettingsFormFrame>
  );
}

interface NewAlertFormProps {
  guildId: string;
  channel: AlertChannel;
  /** Nothing was set up yet, so saving also switches alerts on. */
  switchesOn: boolean;
  /** Alerts are on in this server. */
  alertsOn: boolean;
  /** Closes the form. The streamer's own has nothing to close. */
  onClose?: () => void;
}

/** An alert for a channel that has none here yet. */
export function NewAlertForm({ guildId, channel, switchesOn, alertsOn, onClose }: NewAlertFormProps) {
  const input = (draft: AlertDraft) => ({ guildId, broadcasterId: channel.broadcasterId, ...filled(draft) });
  const form = useSettingsForm<AlertDraft>({
    saved: NEW_ALERT,
    save: (draft) => addDiscordAlert(input(draft)),
    check: (draft) => addAlertSchema.safeParse(input(draft)).error?.issues[0]?.message ?? null,
    done: newAlertSaved(channel.name, alertsOn || switchesOn),
    onSaved: onClose,
  });
  return (
    <SettingsFormFrame form={form} saveLabel={switchesOn ? "Save and switch on" : undefined}>
      <AlertFields guildId={guildId} channel={channel} form={form} />
      {onClose && (
        <Button type="button" variant="ghost" size="sm" className="text-muted-foreground h-11 md:h-8" onClick={() => form.requestLeave(onClose)}>
          Cancel
        </Button>
      )}
    </SettingsFormFrame>
  );
}

"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Switch } from "@repo/ui";
import { switchDiscordAlert } from "@/actions/discord/alerts";
import { OnOrOff } from "@/components/discord/feature-switch";
import { useActionTransition } from "@/hooks/use-action-transition";
import { requestOrFail } from "@/lib/actions/guard-request";
import { type SavedAlert, switchedText } from "@/lib/discord/alerts/alert";

interface AlertSwitchProps {
  guildId: string;
  alert: SavedAlert;
  /** Alerts are on in this server. */
  alertsOn: boolean;
}

/** Pauses the alert of one channel. Saves right away. */
export function AlertSwitch({ guildId, alert: { id, enabled: saved, channel }, alertsOn }: AlertSwitchProps) {
  const [enabled, setEnabled] = useState(saved);
  const [pending, startTransition] = useActionTransition();

  function toggle(next: boolean) {
    setEnabled(next);
    startTransition(async () => {
      const answer = await requestOrFail(
        () => switchDiscordAlert({ guildId, alertId: id, enabled: next }),
        (error) => ({ success: false as const, error }),
        `StreamWizard didn't answer. Reload the page to see if the alert for ${channel.name} is ${next ? "on" : "off"} before you try again.`,
      );
      if (answer.success) {
        toast.success(switchedText(channel.name, { enabled: next, alertsOn }));
      } else {
        setEnabled(!next);
        toast.error(answer.error, { duration: 10_000 });
      }
    });
  }

  return (
    <div className="flex shrink-0 items-center gap-2">
      <OnOrOff enabled={enabled} />
      <Switch checked={enabled} disabled={pending} onCheckedChange={toggle} aria-label={`Alert for ${channel.name}, on or off`} />
    </div>
  );
}

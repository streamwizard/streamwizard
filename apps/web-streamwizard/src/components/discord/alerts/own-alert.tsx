import Link from "next/link";
import type { AlertsPage } from "@/server/discord/alerts/load";
import { NewAlertForm, SavedAlertForm } from "./alert-forms";
import { AlertSwitch } from "./alert-switch";
import { ChannelLine } from "./channel-line";

interface OwnAlertProps extends Pick<AlertsPage, "own" | "ownChannel"> {
  guildId: string;
  isLast: boolean;
  switchesOn: boolean;
  alertsOn: boolean;
  /** There are alerts for other streamers too. */
  hasOthers: boolean;
}

/** The alert for the streamer's own channel. */
export function OwnAlert({ guildId, own, ownChannel, isLast, switchesOn, alertsOn, hasOthers }: OwnAlertProps) {
  const channel = own?.channel ?? ownChannel;
  if (!channel) {
    return (
      <p className="text-muted-foreground text-sm">
          Your StreamWizard account has no Twitch channel yet.{" "}
          <Link href="/dashboard/settings/integrations" className="text-foreground underline">
            Connect Twitch
          </Link>
          , then set up your alert here.
      </p>
    );
  }
  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-4">
        <ChannelLine channel={channel} />
        {/* With only this alert, the switch on top of the page does the same. */}
        {own && (hasOthers || !own.enabled) && <AlertSwitch key={String(own.enabled)} guildId={guildId} alert={own} alertsOn={alertsOn} />}
      </div>
      {own ? (
        <SavedAlertForm key={own.id} guildId={guildId} alert={own} isLast={isLast} />
      ) : (
        <NewAlertForm key={channel.broadcasterId} guildId={guildId} channel={channel} switchesOn={switchesOn} alertsOn={alertsOn} />
      )}
    </div>
  );
}

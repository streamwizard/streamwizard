import Link from "next/link";
import { Card } from "@repo/ui/components/ui/card";
import type { AlertsPage } from "@/server/discord/alerts/load";
import { NewAlertForm, SavedAlertForm } from "./alert-forms";
import { AlertSwitch } from "./alert-switch";
import { ChannelLine } from "./channel-line";

interface OwnAlertProps extends Pick<AlertsPage, "own" | "ownChannel"> {
  guildId: string;
  isLast: boolean;
  switchesOn: boolean;
  alertsOn: boolean;
}

/** The alert for the streamer's own channel. */
export function OwnAlert({ guildId, own, ownChannel, isLast, switchesOn, alertsOn }: OwnAlertProps) {
  const channel = own?.channel ?? ownChannel;
  if (!channel) {
    return (
      <Card className="text-muted-foreground border-dashed p-4 text-sm shadow-none">
        <p>
          Your StreamWizard account has no Twitch channel yet.{" "}
          <Link href="/dashboard/settings/integrations" className="text-foreground underline">
            Connect Twitch
          </Link>
          , then set up your alert here.
        </p>
      </Card>
    );
  }
  return (
    <Card className="gap-5 p-4">
      <div className="flex items-center justify-between gap-4">
        <ChannelLine channel={channel} />
        {own && <AlertSwitch key={String(own.enabled)} guildId={guildId} alert={own} alertsOn={alertsOn} />}
      </div>
      {own ? (
        <SavedAlertForm key={own.id} guildId={guildId} alert={own} isLast={isLast} />
      ) : (
        <NewAlertForm key={channel.broadcasterId} guildId={guildId} channel={channel} switchesOn={switchesOn} alertsOn={alertsOn} />
      )}
    </Card>
  );
}

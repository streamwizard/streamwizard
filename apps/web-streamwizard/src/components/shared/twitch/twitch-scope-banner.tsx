"use client";

import { useTransition } from "react";
import { KeyRound } from "lucide-react";
import { Alert, AlertDescription, AlertTitle, Button } from "@repo/ui";
import { authorizeTwitchFeature } from "@/actions/auth/authorize-twitch";
import type { TwitchScopeFeature } from "@repo/schemas/twitch-scopes";

/** What each feature set is for, in the words the banner and the alert box use. */
export const TWITCH_SCOPE_COPY: Record<TwitchScopeFeature, { title: string; body: string }> = {
  cloud_obs: {
    title: "Cloud OBS needs your stream key",
    body: "Your cloud OBS goes live on your channel with your own Twitch stream key. Twitch only hands it over with your say-so, so this is a one-time Twitch round trip. Until then the instance starts without a key.",
  },
  alert_bans: {
    title: "Ban and timeout alerts need one more Twitch permission",
    body: "Twitch only tells StreamWizard about bans and timeouts with your say-so. Its screen calls this \"moderate\", but StreamWizard only reads who was banned or timed out. It never bans anyone.",
  },
  alert_vips: {
    title: "The new VIP alert needs one more Twitch permission",
    body: "Twitch only tells StreamWizard who your VIPs are with your say-so. It is read only: StreamWizard never adds or removes a VIP.",
  },
  alert_mods: {
    title: "The new mod alert needs one more Twitch permission",
    body: "Twitch only tells StreamWizard who your mods are with your say-so. It is read only: StreamWizard never adds or removes a mod.",
  },
  workflow_polls: {
    title: "Polls need one more Twitch permission",
    body: "A workflow can only start a poll on your channel with your say-so. StreamWizard only starts the polls your workflows set up.",
  },
  workflow_predictions: {
    title: "Predictions need one more Twitch permission",
    body: "A workflow can only start a prediction on your channel with your say-so. StreamWizard only starts the predictions your workflows set up.",
  },
  workflow_raids: {
    title: "Raids need one more Twitch permission",
    body: "A workflow can only start or cancel a raid from your channel with your say-so. StreamWizard only raids who your workflows say.",
  },
  workflow_chat_settings: {
    title: "Chat modes need one more Twitch permission",
    body: "A workflow can only change your chat modes (slow, followers-only, subs-only, emote-only) or shield mode with your say-so. StreamWizard only changes what your workflows say.",
  },
  workflow_chat_cleanup: {
    title: "Deleting and warning need one more Twitch permission",
    body: "A workflow can only delete a chat message or warn a chatter with your say-so. StreamWizard only does it when your workflows say.",
  },
  workflow_vips: {
    title: "VIPs need one more Twitch permission",
    body: "A workflow can only add or remove a VIP with your say-so. StreamWizard only changes the VIPs your workflows say.",
  },
  workflow_ads: {
    title: "Ads need one more Twitch permission",
    body: "A workflow can only run or snooze an ad with your say-so. StreamWizard only does it when your workflows say.",
  },
  workflow_rewards: {
    title: "StreamWizard rewards need one more Twitch permission",
    body: "To make channel point rewards your workflows can turn on and off, reprice, complete or refund, Twitch needs your say-so. StreamWizard only touches the rewards it made for you.",
  },
  workflow_timeouts: {
    title: "Timeouts need one more Twitch permission",
    body: "A workflow can only time out a viewer with your say-so. Twitch's screen calls this managing bans; StreamWizard only times out who your workflows say, for as long as they say.",
  },
};

/**
 * Re-runs the Twitch authorization with the feature's scopes added and brings
 * the user back to `next`. Used by the banner, the cloud OBS setup step, and
 * the goal widgets ("base", for a token from before goals joined base).
 */
export function TwitchConnectButton({
  feature,
  next,
  disabled,
  size = "sm",
  className,
  label = "Connect Twitch",
}: {
  feature: TwitchScopeFeature | "base";
  next: string;
  disabled?: boolean;
  label?: string;
  size?: "sm" | "default";
  className?: string;
}) {
  const [pending, startTransition] = useTransition();
  return (
    <Button
      size={size}
      className={className}
      disabled={disabled || pending}
      onClick={() => startTransition(() => authorizeTwitchFeature(feature, next))}
    >
      <KeyRound className="h-3.5 w-3.5 mr-1.5" />
      {pending ? "Heading to Twitch…" : label}
    </Button>
  );
}

/**
 * Shown when a feature's Twitch scopes are missing from the stored token.
 */
export function TwitchScopeBanner({ feature, next }: { feature: TwitchScopeFeature; next: string }) {
  const { title, body } = TWITCH_SCOPE_COPY[feature];

  return (
    <Alert>
      <KeyRound className="h-4 w-4" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <span>{body}</span>
        <TwitchConnectButton feature={feature} next={next} className="shrink-0" />
      </AlertDescription>
    </Alert>
  );
}

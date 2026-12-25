"use client";

import { type AlertPing, buildLiveAlert, liveAlertInput, sampleAlertFacts } from "@repo/discord-message/alerts";
import { Suspense } from "react";
import { PreviewFigure } from "@/components/discord/clips/preview-figure";
import { ComponentsPreview } from "@/components/discord/parts/components-preview";
import { useServerOptions } from "@/components/discord/parts/server-options";
import type { AlertChannel } from "@/lib/discord/alerts/alert";

interface AlertPreviewProps {
  channel: AlertChannel;
  text: string;
  ping: AlertPing;
}

/** The alert as Discord shows it, with a made-up stream. Built by the same code as the real one. */
export function AlertPreview(props: AlertPreviewProps) {
  return (
    <PreviewFigure caption="What it looks like in Discord. Your real title, category and picture go in when the stream starts.">
      <Suspense fallback={<Post {...props} />}>
        <PostWithRoles {...props} />
      </Suspense>
    </PreviewFigure>
  );
}

function Post({ channel, text, ping, roleNames }: AlertPreviewProps & { roleNames?: Record<string, string> }) {
  return <ComponentsPreview payload={buildLiveAlert(liveAlertInput(sampleAlertFacts(channel), text), ping)} roleNames={roleNames} />;
}

function PostWithRoles(props: AlertPreviewProps) {
  const answer = useServerOptions();
  const roles = answer.status === "ready" ? answer.roles : [];
  return <Post {...props} roleNames={Object.fromEntries(roles.map(({ value, label }) => [value, label]))} />;
}

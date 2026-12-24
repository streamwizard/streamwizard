"use client";

import { Suspense } from "react";
import { useServerOptions } from "@/components/discord/parts/server-options";

function Name({ id }: { id: string }) {
  const answer = useServerOptions();
  // Discord didn't say, so it isn't called deleted.
  if (answer.status === "unread") return <>your saved channel</>;
  return <>{answer.channels.find(({ value }) => value === id)?.label ?? "a hidden or deleted channel"}</>;
}

/** A channel by its name, once Discord told us. */
export function ChannelName({ id }: { id: string }) {
  return (
    <Suspense fallback="…">
      <Name id={id} />
    </Suspense>
  );
}

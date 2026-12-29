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

function Role({ id }: { id: string }) {
  const answer = useServerOptions();
  if (answer.status === "unread") return <>your saved role</>;
  const role = answer.roles.find(({ value }) => value === id);
  return <>{role ? `@${role.label.replace(/^@/, "")}` : "a deleted role"}</>;
}

/** The same for a role. */
export function RoleName({ id }: { id: string }) {
  return (
    <Suspense fallback="…">
      <Role id={id} />
    </Suspense>
  );
}

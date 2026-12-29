import type { ReactNode } from "react";
import type { ActiveServer } from "@/server/discord/servers/page";
import { loadServerOptions } from "@/server/discord/servers/picker-options";
import { cn } from "@/lib/utils";
import { ServerOptionsProvider } from "./server-options";

interface PartPageProps {
  access: ActiveServer;
  /** For a message: its editor has settings next to it. */
  wide?: boolean;
  children: ReactNode;
}

/** Around the page of one part of a module. */
export function PartPage({ access, wide = false, children }: PartPageProps) {
  return (
    // Not awaited: only the pickers and the names wait for Discord.
    <ServerOptionsProvider options={loadServerOptions(access.server)}>
      <div className={cn("space-y-4", !wide && "max-w-3xl")}>{children}</div>
    </ServerOptionsProvider>
  );
}

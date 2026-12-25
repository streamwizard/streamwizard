"use client";

import { createContext, type ReactNode, use } from "react";
import type { ServerOptions } from "@/lib/discord/picker-options";

const Options = createContext<Promise<ServerOptions> | null>(null);

/** Gives the pickers inside it the channels and roles that loadServerOptions() asks Discord for. */
export function ServerOptionsProvider({ options, children }: { options: Promise<ServerOptions>; children: ReactNode }) {
  return <Options value={options}>{children}</Options>;
}

/** Waits for Discord's answer, so only for something inside a <Suspense>. The pickers here bring their own. */
export function useServerOptions(): ServerOptions {
  const options = use(Options);
  if (!options) throw new Error("A Discord picker is outside <ServerOptionsProvider>");
  return use(options);
}

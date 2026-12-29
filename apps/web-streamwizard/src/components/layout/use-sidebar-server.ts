import { useEffect, useSyncExternalStore } from "react";
import { useParams } from "next/navigation";
import type { SidebarServer } from "@/lib/discord/pages";

const LAST_KEY = "discord-sidebar-server";
const never = () => () => {};

function readLast(): string | null {
  try {
    return window.localStorage.getItem(LAST_KEY);
  } catch {
    return null;
  }
}

/**
 * The Discord server the sidebar is about: the one on the screen, else the last
 * one that was, else the first. Without one on the screen it is never a server
 * that stopped. Nothing when the address has a server that isn't theirs.
 */
export function useSidebarServer(servers: SidebarServer[]): SidebarServer | undefined {
  const { guildId: onScreen } = useParams<{ guildId?: string }>();
  const last = useSyncExternalStore(never, readLast, () => null);

  useEffect(() => {
    if (!onScreen) return;
    try {
      window.localStorage.setItem(LAST_KEY, onScreen);
    } catch {
      // Not allowed to save: then it starts at the first server next time.
    }
  }, [onScreen]);

  if (onScreen) return servers.find(({ guildId }) => guildId === onScreen);
  const active = servers.filter(({ isActive }) => isActive);
  return active.find(({ guildId }) => guildId === last) ?? active[0];
}

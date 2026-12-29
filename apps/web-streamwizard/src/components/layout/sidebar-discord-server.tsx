"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Check, ChevronsUpDown } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@repo/ui/components/ui/dropdown-menu";
import { SidebarMenuButton } from "@repo/ui/components/ui/sidebar";
import { ServerIcon } from "@/components/shared/discord/server-icon";
import { discordServerPath, type SidebarServer } from "@/lib/discord/pages";
import { useCloseMobileSidebar } from "./use-close-mobile-sidebar";

interface SidebarDiscordServerProps {
  current: SidebarServer;
  servers: SidebarServer[];
  isActive: boolean;
}

/** The way to the overview of a server, with its icon and name. With more than one server it opens a list of them. */
export function SidebarDiscordServer({ current, servers, isActive }: SidebarDiscordServerProps) {
  const pathname = usePathname();
  const closeMobile = useCloseMobileSidebar();
  const [open, setOpen] = useState(false);
  // One that stopped has no pages here. It is in the list of servers.
  const choices = servers.filter((server) => server.isActive || server.guildId === current.guildId);

  const linkTo = ({ guildId }: SidebarServer) => {
    const href = discordServerPath(guildId);
    return { href, "aria-current": pathname === href ? ("page" as const) : undefined };
  };
  const name = (
    <>
      {/* Bigger than the icons of the pages under it, but in line with them. */}
      <ServerIcon {...current} className="-ml-0.5 mr-1.5 size-5 rounded-sm text-xs" />
      <span className="min-w-0 truncate">{current.name}</span>
    </>
  );
  if (choices.length < 2) {
    return (
      <SidebarMenuButton asChild isActive={isActive}>
        <Link {...linkTo(current)} onClick={closeMobile}>
          {name}
        </Link>
      </SidebarMenuButton>
    );
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <SidebarMenuButton isActive={isActive}>
          {name}
          <span className="sr-only">, pick a server</span>
          <ChevronsUpDown aria-hidden className="-mr-0.5 ml-auto" />
        </SidebarMenuButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-(--radix-dropdown-menu-trigger-width) min-w-56">
        {choices.map((server) => (
          // A link: a page with unsaved work asks before it lets go of one. The menu doesn't close by itself then.
          <DropdownMenuItem
            key={server.guildId}
            asChild
            className="min-h-11 cursor-pointer gap-2 md:min-h-9"
            onClick={() => {
              setOpen(false);
              closeMobile();
            }}
          >
            <Link {...linkTo(server)}>
              <ServerIcon {...server} className="size-6 rounded-md text-xs" />
              <span className="min-w-0 flex-1 truncate">{server.name}</span>
              {server.guildId === current.guildId && <Check aria-label="Shown now" className="size-4" />}
            </Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

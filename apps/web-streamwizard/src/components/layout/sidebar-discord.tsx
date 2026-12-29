"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { FaDiscord } from "react-icons/fa";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@repo/ui/components/ui/collapsible";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@repo/ui/components/ui/sidebar";
import { cn } from "@/lib/utils";
import { DANGER_PAGE, DISCORD_HOME, DISCORD_MODULES, type DiscordModule, discordServerPath, type SidebarServer } from "@/lib/discord/pages";
import { SidebarDiscordServer } from "./sidebar-discord-server";
import { useCloseMobileSidebar } from "./use-close-mobile-sidebar";
import { useSidebarServer } from "./use-sidebar-server";

const DANGER =
  "text-destructive hover:bg-destructive/10 hover:text-destructive active:bg-destructive/10 active:text-destructive data-[active=true]:bg-destructive/10 data-[active=true]:text-destructive";

/**
 * The Discord bot in the sidebar: the server it is about, with the pages of that
 * server under it. One that stopped has no pages. A module with parts is no
 * page: it opens the menu with its parts, one module at a time, so the list stays short.
 */
export function SidebarDiscord({ servers }: { /** Also those that stopped. */ servers: SidebarServer[] }) {
  const pathname = usePathname();
  const closeMobile = useCloseMobileSidebar();
  const server = useSidebarServer(servers);
  const serverId = server?.isActive ? server.guildId : undefined;

  /** A message has a page of its own under Messages, so that one counts for Messages. */
  const isIn = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  const listed: readonly Omit<DiscordModule, "description">[] = serverId ? [...DISCORD_MODULES, DANGER_PAGE] : [];
  const modules = listed.map(({ segment, label, icon, parts = [] }) => {
    const href = discordServerPath(serverId!, segment);
    return { href, label, icon, isDanger: segment === DANGER_PAGE.segment, parts: parts.map((part) => ({ href: `${href}/${part.segment}`, label: part.label })) };
  });
  const current = modules.find(({ href }) => isIn(href))?.href;
  /** The overview of a server, or the list of servers. */
  const isOnTop = isIn(DISCORD_HOME) && !current;

  // The menu of the page on the screen is open, until somebody opens or closes one there.
  const [picked, setPicked] = useState<{ on: string | undefined; menu: string | undefined }>();
  const openMenu = picked && picked.on === current ? picked.menu : current;

  // The bot is at the end of the sidebar, so its menu can open below the edge. While it
  // slides open it has no height yet, so that is looked at again once it is there.
  const openItem = useRef<HTMLLIElement>(null);
  useEffect(() => {
    // In braces: newer browsers return a promise, which React would take for the clean-up.
    openItem.current?.scrollIntoView({ block: "nearest" });
  }, [pathname, openMenu]);

  const linkTo = (href: string) => ({ href, "data-record": "true", "aria-current": pathname === href ? ("page" as const) : undefined, onClick: closeMobile });

  return (
    <SidebarGroup>
      <SidebarGroupLabel data-record="true">Discord bot</SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu>
          <SidebarMenuItem ref={isOnTop ? openItem : undefined}>
            {server ? (
              <SidebarDiscordServer current={server} servers={servers} isActive={isOnTop} />
            ) : (
              <SidebarMenuButton asChild isActive={isOnTop}>
                <Link {...linkTo(DISCORD_HOME)}>
                  <FaDiscord aria-hidden className="mr-2 h-4 w-4" />
                  Your servers
                </Link>
              </SidebarMenuButton>
            )}
          </SidebarMenuItem>
          {modules.map(({ href, label, icon: Icon, isDanger, parts }) => {
            const isOpen = href === openMenu;
            const isCurrent = href === current;
            const name = (
              <>
                <Icon aria-hidden className="mr-2 h-4 w-4" />
                {label}
              </>
            );
            if (parts.length === 0) {
              return (
                <SidebarMenuItem key={href} ref={isCurrent ? openItem : undefined}>
                  <SidebarMenuButton asChild isActive={isCurrent} className={cn(isDanger && DANGER)}>
                    <Link {...linkTo(href)}>{name}</Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              );
            }
            // Closed, it stands for the page inside it.
            const isActive = isCurrent && !(isOpen && parts.some((part) => isIn(part.href)));
            return (
              <Collapsible key={href} asChild open={isOpen} onOpenChange={(next) => setPicked({ on: current, menu: next ? href : undefined })}>
                <SidebarMenuItem ref={isOpen ? openItem : undefined}>
                  <CollapsibleTrigger asChild>
                    <SidebarMenuButton isActive={isActive} data-record="true">
                      {name}
                      <ChevronRight aria-hidden className={cn("-mr-0.5 ml-auto transition-transform motion-reduce:transition-none", isOpen && "rotate-90")} />
                    </SidebarMenuButton>
                  </CollapsibleTrigger>
                  <CollapsibleContent
                    className="overflow-hidden [--radix-accordion-content-height:var(--radix-collapsible-content-height)] data-[state=closed]:animate-accordion-up data-[state=open]:animate-accordion-down motion-reduce:animate-none!"
                    onAnimationEnd={() => openItem.current?.scrollIntoView({ block: "nearest", behavior: "smooth" })}
                  >
                    <SidebarMenuSub className="mr-0 pr-0">
                      {parts.map((part) => (
                        <SidebarMenuSubItem key={part.href}>
                          <SidebarMenuSubButton asChild isActive={isIn(part.href)} className="h-11 md:h-7">
                            <Link {...linkTo(part.href)}>{part.label}</Link>
                          </SidebarMenuSubButton>
                        </SidebarMenuSubItem>
                      ))}
                    </SidebarMenuSub>
                  </CollapsibleContent>
                </SidebarMenuItem>
              </Collapsible>
            );
          })}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

"use client";

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@repo/ui";
import { discordInviteLink, docsLink } from "@/lib/constant";
import type { Database } from "@repo/supabase/types/supabase";
import { User } from "@supabase/supabase-js";
import { BarChart2, BookOpen, Cloud, FileVideoCamera, FolderOpen, Hash, Layers, MessageSquareText, Radio, Workflow } from "lucide-react";
import { StreamWizardLogo } from "@/components/shared/streamwizard-logo";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { FaDiscord } from "react-icons/fa";
import { Separator } from "@repo/ui";
import { DashboardUserNav } from "./dashboard-user-nav";
import SidebarClips from "./sidebar-clips";
import { useCloseMobileSidebar } from "./use-close-mobile-sidebar";

interface AppSidebarProps extends React.ComponentProps<typeof Sidebar> {
  user: User;
  folders: Database["public"]["Tables"]["clip_folders"]["Row"][];
  folderClipCounts: Record<string, number>;
  hasCloudObsAccess?: boolean;
  showsDiscordBot?: boolean;
}

export function AppSidebar({
  user,
  folders,
  folderClipCounts,
  hasCloudObsAccess = false,
  showsDiscordBot = false,
  ...props
}: AppSidebarProps) {
  const closeMobile = useCloseMobileSidebar();
  const pathname = usePathname();

  return (
    <Sidebar className="h-full" {...props}>
      <SidebarHeader>
        <div className="flex flex-row items-center gap-2 px-4 mt-4 justify-center">
          <Link href="/" aria-label="StreamWizard home" className="rounded-md">
            <StreamWizardLogo
              width={160}
              height={160}
              style={{ width: 160, height: 160 }}
              priority
            />
          </Link>
        </div>
        <span className="my-4">
          <Separator />
        </span>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel data-record="true">Overview</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton asChild isActive={pathname === "/dashboard"}>
                  <Link data-record="true" href="/dashboard" onClick={closeMobile}>
                    <BarChart2 className="mr-2 h-4 w-4" />
                    Stream Analytics
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarGroup>
          <SidebarGroupLabel data-record="true">Clips</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton asChild isActive={pathname.startsWith("/dashboard/vods")}>
                  <Link data-record="true" href="/dashboard/vods" onClick={closeMobile}>
                    <FileVideoCamera className="mr-2 h-4 w-4" />
                    Vods
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarClips clipFolders={folders} clipCounts={folderClipCounts} />
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        {hasCloudObsAccess && (
          <SidebarGroup>
            <SidebarGroupLabel data-record="true">IRL</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton asChild isActive={pathname.startsWith("/dashboard/irl/obs")}>
                    <Link data-record="true" href="/dashboard/irl/obs" onClick={closeMobile}>
                      <Cloud className="mr-2 h-4 w-4" />
                      Cloud OBS
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
                <SidebarMenuItem>
                  <SidebarMenuButton asChild isActive={pathname.startsWith("/dashboard/irl/ingest")}>
                    <Link data-record="true" href="/dashboard/irl/ingest" onClick={closeMobile}>
                      <Radio className="mr-2 h-4 w-4" />
                      Stream keys
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}

        <SidebarGroup>
          <SidebarGroupLabel data-record="true">Overlays</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  asChild
                  isActive={
                    pathname.startsWith("/dashboard/overlays") || pathname.startsWith("/dashboard/widgets")
                  }
                >
                  <Link data-record="true" href="/dashboard/overlays" onClick={closeMobile}>
                    <Layers className="mr-2 h-4 w-4" />
                    Overlay Editor
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton asChild isActive={pathname.startsWith("/dashboard/media")}>
                  <Link data-record="true" href="/dashboard/media" onClick={closeMobile}>
                    <FolderOpen className="mr-2 h-4 w-4" />
                    Media
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>

            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupLabel data-record="true">Automation</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton asChild isActive={pathname.startsWith("/dashboard/commands")}>
                  <Link data-record="true" href="/dashboard/commands" onClick={closeMobile}>
                    <MessageSquareText className="mr-2 h-4 w-4" />
                    Commands
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton asChild isActive={pathname.startsWith("/dashboard/workflows") && !pathname.startsWith("/dashboard/workflows/values")}>
                  <Link data-record="true" href="/dashboard/workflows" onClick={closeMobile}>
                    <Workflow className="mr-2 h-4 w-4" />
                    Workflows
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton asChild isActive={pathname.startsWith("/dashboard/workflows/values")}>
                  <Link data-record="true" href="/dashboard/workflows/values" onClick={closeMobile}>
                    <Hash className="mr-2 h-4 w-4" />
                    Saved values
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        {showsDiscordBot && (
          <SidebarGroup>
            <SidebarGroupLabel data-record="true">Discord</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton asChild isActive={pathname.startsWith("/dashboard/discord")}>
                    <Link data-record="true" href="/dashboard/discord" onClick={closeMobile}>
                      <FaDiscord className="mr-2 h-4 w-4" />
                      Discord bot
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>
      <SidebarFooter>
        <SidebarFooter>
          <SidebarMenu>
            <SidebarMenuItem>
              <Link
                href={discordInviteLink}
                target="_blank"
                className="items flex h-8 w-full select-none items-center justify-between rounded-md pl-3 pr-3 text-sm text-sidebar-foreground/80 transition hover:cursor-pointer hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
              >
                <div className="flex flex-row items-center gap-2">
                  <div className="flex h-6 w-6 items-center justify-center rounded-full ">
                    <FaDiscord className="h-4 w-4 text-[#002bff]" />
                  </div>
                  <p className="text-sm font-medium leading-none">Discord Community</p>
                </div>
              </Link>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <Link
                href={docsLink}
                target="_blank"
                rel="noreferrer"
                className="items flex h-8 w-full select-none items-center justify-between rounded-md pl-3 pr-3 text-sm text-sidebar-foreground/80 transition hover:cursor-pointer hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
              >
                <div className="flex flex-row items-center gap-2">
                  <div className="flex h-6 w-6 items-center justify-center rounded-full ">
                    <BookOpen className="h-4 w-4" />
                  </div>
                  <p className="text-sm font-medium leading-none">Docs</p>
                </div>
              </Link>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <DashboardUserNav profile_img={user.user_metadata.avatar_url} username={user.user_metadata.full_name} />
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
      </SidebarFooter>
    </Sidebar>
  );
}

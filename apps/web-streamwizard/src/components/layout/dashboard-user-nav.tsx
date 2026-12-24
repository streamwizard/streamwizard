"use client";
import { LinkIcon, LogOut, Moon, MoreHorizontal, Sun } from "lucide-react";
import Link from "next/link";
import { useThemeTransition } from "@/hooks/use-theme-transition";

import { Avatar, AvatarFallback, AvatarImage } from "@repo/ui";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@repo/ui";
import { logout } from "@/actions/auth/logout";
import { guardRequest } from "@/lib/actions/guard-request";
import { resetUser } from "@repo/posthog";

export function DashboardUserNav({ username, profile_img }: { username: string; profile_img: string }) {
  const { switchToLight, switchToDark, switchToSystem } = useThemeTransition();

  const signOut = async () => {
    resetUser(); // unlink PostHog identity before session is destroyed
    await guardRequest(
      () => logout(),
      "We didn't get an answer, so you may still be signed in. Check your connection, then log out again.",
    );
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="flex h-8 w-full select-none items-center justify-between rounded-md pl-3 pr-3 text-sm text-sidebar-foreground/80 outline-hidden ring-sidebar-ring transition hover:cursor-pointer hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2"
        >
          <span className="flex flex-row items-center gap-2.5">
            <Avatar className="h-6 w-6 truncate border border-border">
              <AvatarImage src={profile_img} alt={`@${username}`} />
              <AvatarFallback>{username.at(0)}</AvatarFallback>
            </Avatar>
            <span className="max-w-[140px] truncate text-sm capitalize">{username}</span>
          </span>
          <MoreHorizontal className="h-3 w-3" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-56 select-none" align="center" forceMount>
        <DropdownMenuLabel className="font-normal">
          <div className="flex flex-col space-y-1">
            <p className="text-sm font-medium leading-none capitalize">{username}</p>
          </div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem className="cursor-pointer" asChild>
            <Link href="/">
              <LinkIcon className="mr-2 h-3 w-3" />
              Home
            </Link>
          </DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem className="cursor-pointer" asChild>
            <Link href="/dashboard/settings/account">
              <LinkIcon className="mr-2 h-3 w-3" />
              Settings
            </Link>
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="cursor-pointer">
              <Sun className="mr-2 h-3 w-3 rotate-0 scale-100 transition-all dark:-rotate-90 dark:scale-0" />
              <Moon className="absolute mr-2 ml-0 h-3 w-3 rotate-90 scale-0 transition-all dark:rotate-0 dark:scale-100" />
              <span className="ml-5">Theme</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem onClick={() => switchToLight()} className="cursor-pointer">
                <Sun className="mr-2 h-3 w-3" />
                Light
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => switchToDark()} className="cursor-pointer">
                <Moon className="mr-2 h-3 w-3" />
                Dark
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => switchToSystem()} className="cursor-pointer">
                <LinkIcon className="mr-2 h-3 w-3" />
                System
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="text-destructive hover:cursor-pointer focus:bg-destructive focus:text-destructive-foreground" onClick={signOut}>
          <LogOut className="mr-2 h-3 w-3" />
          Log out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

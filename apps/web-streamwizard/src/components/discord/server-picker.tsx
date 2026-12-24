"use client";

import { useState } from "react";
import Link from "next/link";
import { useSelectedLayoutSegment } from "next/navigation";
import { Check, ChevronsUpDown } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@repo/ui/components/ui/dropdown-menu";
import { discordServerPath } from "@/lib/discord/tabs";
import { ServerIcon } from "./server-icon";

export interface PickableServer {
  guildId: string;
  name: string;
  iconHash: string | null;
}

/** The name of the server on top of its pages. With more than one it opens a list, and keeps the tab. */
export function ServerPicker({ current, servers }: { current: PickableServer; servers: PickableServer[] }) {
  const segment = useSelectedLayoutSegment() ?? "";
  const [open, setOpen] = useState(false);

  const name = (
    <>
      <ServerIcon {...current} />
      <span className="min-w-0 truncate">{current.name}</span>
    </>
  );
  if (servers.length < 2) {
    return <h1 className="flex min-w-0 items-center gap-3 text-2xl font-semibold tracking-tight">{name}</h1>;
  }

  return (
    <h1 className="flex min-w-0 text-2xl font-semibold tracking-tight">
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger className="hover:bg-accent focus-visible:ring-ring/50 -m-1.5 flex min-w-0 cursor-pointer items-center gap-3 rounded-lg p-1.5 text-left outline-none focus-visible:ring-[3px]">
          {name}
          <ChevronsUpDown aria-hidden className="text-muted-foreground h-4 w-4 shrink-0" />
          <span className="sr-only">, pick another server</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-72 max-w-[calc(100vw-2rem)]">
          {servers.map((server) => (
            // A link: a page with unsaved work asks before it lets go of one. The menu doesn't close by itself then.
            <DropdownMenuItem key={server.guildId} asChild className="min-h-11 gap-3" onClick={() => setOpen(false)}>
              <Link href={discordServerPath(server.guildId, segment)}>
                <ServerIcon {...server} className="size-7" />
                <span className="min-w-0 flex-1 truncate">{server.name}</span>
                {server.guildId === current.guildId && <Check aria-label="This one" className="h-4 w-4" />}
              </Link>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </h1>
  );
}

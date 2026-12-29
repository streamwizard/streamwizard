"use client";

import { Card, cn } from "@repo/ui";
import { builtinOf } from "@repo/commands/builtins";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { shownName } from "@/lib/commands/describe";
import type { CommandItem } from "@/server/commands/load";
import { CommandSwitch } from "./command-switch";

/** The ready-made commands of a tab next to Commands, with the same switch as there. */
export function CommandCards({ commands, label }: { commands: CommandItem[]; label: string }) {
  const router = useRouter();
  if (commands.length === 0) return null;
  return (
    <Card className="py-0">
      <ul className={cn("divide-y", commands.length <= 3 && "md:flex md:divide-x md:divide-y-0")} aria-label={label}>
        {commands.map((item) => (
          <li key={item.readyMade?.id ?? item.command.builtin} className="flex flex-1 items-center gap-3 p-4">
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-medium [overflow-wrap:anywhere]">{shownName(item.command)}</h2>
              <p className="text-muted-foreground text-sm">{item.readyMade?.description ?? builtinOf(item.command.builtin)?.description}</p>
              {/* The workflow is made when the command is first switched on. */}
              {item.command.workflowId && (
                <Link
                  href={`/dashboard/workflows/${item.command.workflowId}`}
                  aria-label={`Open workflow of ${shownName(item.command)}`}
                  className="text-muted-foreground hover:text-foreground relative mt-1 inline-block text-xs underline underline-offset-4 after:absolute after:-inset-x-2 after:-inset-y-3.5"
                >
                  Open workflow
                </Link>
              )}
            </div>
            <CommandSwitch item={item} onIncomplete={() => router.push(`/dashboard/workflows/${item.command.workflowId}`)} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

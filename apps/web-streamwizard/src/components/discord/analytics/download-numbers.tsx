"use client";

import { Download } from "lucide-react";
import { toast } from "sonner";
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@repo/ui";
import { Spinner } from "@repo/ui/components/ui/spinner";
import { downloadDiscordAnalytics } from "@/actions/discord/analytics";
import { useActionTransition } from "@/hooks/use-action-transition";
import type { ExportKind } from "@/lib/discord/analytics/export";
import type { AnalyticsView } from "@/lib/discord/analytics/periods";
import { csvSeparator, saveCsv } from "@/lib/save-file";

interface DownloadNumbersProps {
  guildId: string;
  /** What is on the screen. */
  view: AnalyticsView;
  /** The invite tracker is on. */
  withInvites: boolean;
}

/** The numbers on the page as a file for a spreadsheet, one for each kind of total. */
export function DownloadNumbers({ guildId, view, withInvites }: DownloadNumbersProps) {
  const [pending, startTransition] = useActionTransition();

  const download = (kind: ExportKind) =>
    startTransition(async () => {
      const answer = await downloadDiscordAnalytics({ guildId, view: view.key, kind, separator: csvSeparator() });
      if (answer.success) saveCsv(answer.name, answer.csv);
      else toast.error(answer.error);
    }, "We didn't get an answer, so there is no file. Try again in a minute.");

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="h-11 md:h-9" disabled={pending}>
          {pending ? <Spinner /> : <Download aria-hidden />}
          Download
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" collisionPadding={8}>
        <DropdownMenuItem className="min-h-11 md:min-h-8" onSelect={() => download("days")}>
          Per day
        </DropdownMenuItem>
        <DropdownMenuItem className="min-h-11 md:min-h-8" onSelect={() => download("channels")}>
          Per channel
        </DropdownMenuItem>
        {withInvites && (
          <DropdownMenuItem className="min-h-11 md:min-h-8" onSelect={() => download("invites")}>
            Per invite link
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

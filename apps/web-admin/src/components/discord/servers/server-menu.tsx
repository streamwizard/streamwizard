"use client";

import Link from "next/link";
import { useState } from "react";
import { Info, Power, PowerOff, UserRound } from "lucide-react";
import { DropdownMenuItem } from "@repo/ui";
import { RowMenu } from "@/components/shared/row-menu";
import type { StreamerServer } from "@/types/discord";
import { ServerDetailsDialog } from "./server-details-dialog";
import { serverName } from "./server-state";
import { AllowServerDialog, TurnOffServerDialog } from "./server-switch-dialogs";

/** What staff can do about one streamer's server. */
export function ServerMenu({ server }: { server: StreamerServer }) {
  const [dialog, setDialog] = useState<"details" | "off" | "allow" | null>(null);
  const close = () => setDialog(null);
  const off = server.block !== null;

  return (
    <>
      <RowMenu label={serverName(server)}>
        <DropdownMenuItem onSelect={() => setDialog("details")}>
          <Info aria-hidden />
          Details
        </DropdownMenuItem>
        {server.owner && (
          <DropdownMenuItem asChild>
            <Link href={`/users/${server.owner.userId}`}>
              <UserRound aria-hidden />
              Open the owner
            </Link>
          </DropdownMenuItem>
        )}
        {off && (
          <DropdownMenuItem onSelect={() => setDialog("allow")}>
            <Power aria-hidden />
            Allow again
          </DropdownMenuItem>
        )}
        {/* Also for one that is off while the bot is still in it: that asks the bot to leave once more. */}
        {(!off || server.botIsIn) && (
          <DropdownMenuItem variant="destructive" onSelect={() => setDialog("off")}>
            <PowerOff aria-hidden />
            {off ? "Have the bot leave" : "Turn off for this server"}
          </DropdownMenuItem>
        )}
      </RowMenu>
      {dialog === "details" && <ServerDetailsDialog server={server} onClose={close} />}
      {dialog === "off" && <TurnOffServerDialog server={server} onClose={close} />}
      {dialog === "allow" && <AllowServerDialog server={server} onClose={close} />}
    </>
  );
}

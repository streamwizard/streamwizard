"use client";

import { useState } from "react";
import Link from "next/link";
import { Button } from "@repo/ui";
import { LocalTime } from "@/components/shared/local-time";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/shared/responsive-dialog";
import type { StreamerServer } from "@/types/discord";
import { SERVER_STATES, serverName, stateReason, stillHasBot } from "./server-state";

/** "live_role" reads as "Live role". */
const words = (key: string) => {
  const text = key.replaceAll("_", " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
};

const problemCount = (count: number) => `${count} ${count === 1 ? "problem" : "problems"}`;

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </>
  );
}

/** Everything we know about a server, with each problem the bot has there. */
export function ServerDetailsDialog({ server, onClose }: { server: StreamerServer; onClose: () => void }) {
  const reason = stateReason(server);
  return (
    <ResponsiveDialog open onOpenChange={(open) => !open && onClose()}>
      <ResponsiveDialogContent className="sm:max-w-[520px]">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle className="[overflow-wrap:anywhere]">{serverName(server)}</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            {SERVER_STATES[server.state].label}
            {reason && `: ${reason}`}
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
          <Row label="Server id">
            <span className="font-mono text-xs">{server.guildId}</span>
          </Row>
          {server.owner && (
            <Row label="Owner">
              <Link href={`/users/${server.owner.userId}`} className="underline">
                {server.owner.name}
              </Link>
            </Row>
          )}
          {server.addedAt && (
            <Row label="Added">
              <LocalTime iso={server.addedAt} />
            </Row>
          )}
          {server.state === "ended" && server.endedAt && (
            <Row label="Ended">
              <LocalTime iso={server.endedAt} />. The bot leaves 14 days after that.
            </Row>
          )}
          {server.removedAt && (
            <Row label="Bot left">
              <LocalTime iso={server.removedAt} />
            </Row>
          )}
          {server.block && (
            <Row label="Turned off">
              <LocalTime iso={server.block.at} />
              {server.block.by && ` by ${server.block.by}`}
              {stillHasBot(server) && ". The bot is still in the server."}
            </Row>
          )}
        </dl>
        {server.botIsIn && (
          <section className="space-y-2 text-sm">
            <h3 className="font-medium">{server.problems.length === 0 ? "No problems" : problemCount(server.problems.length)}</h3>
            {server.problems.length > 0 && (
              <ul className="divide-y rounded-md border">
                {server.problems.map((problem) => (
                  <li key={`${problem.feature}-${problem.code}-${problem.subjectId}`} className="space-y-0.5 px-3 py-2">
                    <p className="font-medium">
                      {words(problem.feature)}
                      <span className="font-normal text-muted-foreground">
                        {" "}
                        since <LocalTime iso={problem.since} format="date" />
                      </span>
                    </p>
                    <p className="[overflow-wrap:anywhere]">{problem.detail ?? words(problem.code)}</p>
                    {/* What to do about it is looked up by its code, in docs/discord-servers.md. */}
                    <p className="font-mono text-xs text-muted-foreground">{problem.code}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

/** The count in the list. Opens the problems themselves. */
export function ProblemCountButton({ server }: { server: StreamerServer }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="link"
        size="sm"
        className="h-auto min-h-6 p-0 text-amber-700 dark:text-amber-400"
        aria-label={`${problemCount(server.problems.length)} in ${serverName(server)}`}
        onClick={() => setOpen(true)}
      >
        {problemCount(server.problems.length)}
      </Button>
      {open && <ServerDetailsDialog server={server} onClose={() => setOpen(false)} />}
    </>
  );
}

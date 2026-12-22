"use client";

import { Button } from "@repo/ui";
import Link from "next/link";
import { useState } from "react";
import { takeDownShared } from "@/actions/workflow-library/workflow-library";
import { LocalTime } from "@/components/shared/local-time";
import { ReasonDialog } from "@/components/workflow-library/reason-dialog";
import { useDecision } from "@/components/workflow-library/use-decision";

export interface PublishedItem {
  id: string;
  name: string;
  publishedAt: string;
  maker: { userId: string; twitchName: string | null };
  /** Its public page; null when the site's address isn't set. */
  url: string | null;
}

/** What is in the library, each with a way out of it. */
export function PublishedList({ items }: { items: PublishedItem[] }) {
  const { pending, decide } = useDecision();
  const [removing, setRemoving] = useState<PublishedItem | null>(null);

  return (
    <>
      <ul className="divide-y rounded-lg border">
        {items.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 p-3 text-sm">
            <div className="min-w-0 flex-1">
              <p className="font-medium [overflow-wrap:anywhere]">
                {item.url ? (
                  <a href={item.url} target="_blank" rel="noreferrer" className="hover:underline">
                    {item.name}
                  </a>
                ) : (
                  item.name
                )}
              </p>
              <p className="text-xs text-muted-foreground">
                By{" "}
                <Link href={`/users/${item.maker.userId}`} className="underline">
                  {item.maker.twitchName ?? "someone without Twitch"}
                </Link>
                , approved <LocalTime iso={item.publishedAt} format="date" />
              </p>
            </div>
            <Button variant="outline" size="sm" disabled={pending} onClick={() => setRemoving(item)}>
              Take out
            </Button>
          </li>
        ))}
      </ul>
      {removing && (
        <ReasonDialog
          title={`Take "${removing.name}" out of the library?`}
          description="It's gone from the site right away. Copies streamers already made stay theirs."
          confirmLabel="Take out"
          pending={pending}
          onCancel={() => setRemoving(null)}
          onConfirm={(note) => decide(() => takeDownShared({ id: removing.id, note }), `"${removing.name}" is out of the library.`, () => setRemoving(null))}
        />
      )}
    </>
  );
}

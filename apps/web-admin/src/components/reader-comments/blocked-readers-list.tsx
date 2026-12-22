"use client";

import { toast } from "sonner";
import type { BlockedReader } from "@repo/supabase/queries/reader-comments/admin";
import { Button, Card, CardContent } from "@repo/ui";
import { setReaderBlockedAction } from "@/actions/reader-comments/reader-comments";
import { DataList, type DataColumn } from "@/components/shared/data-list";
import { LocalTime } from "@/components/shared/local-time";
import { useActionTransition } from "@/hooks/use-action-transition";

const COLUMNS: DataColumn<BlockedReader>[] = [
  { key: "name", header: "Reader", mobile: "title", cell: (reader) => <bdi>{reader.name ?? "No Twitch name"}</bdi> },
  { key: "blocked", header: "Blocked", cell: (reader) => <LocalTime iso={reader.blocked_at} /> },
  { key: "comments", header: "Comments", className: "tabular-nums", cell: (reader) => reader.comments },
];

export function BlockedReadersList({ readers }: { readers: BlockedReader[] }) {
  const [pending, start] = useActionTransition();
  const unblock = (reader: BlockedReader) =>
    start(async () => {
      const result = await setReaderBlockedAction({ userId: reader.user_id, blocked: false });
      if (result.error) return void toast.error(result.error);
      toast.success("Unblocked. Their next comment waits for you.");
    });

  return (
    <Card className="py-0">
      <CardContent className="px-0 sm:px-2">
        <DataList
          rows={readers}
          rowKey={(reader) => reader.user_id}
          rowHref={(reader) => `/users/${reader.user_id}`}
          columns={COLUMNS}
          actions={(reader) => (
            <Button variant="outline" size="sm" className="h-11 md:h-8" disabled={pending} onClick={() => unblock(reader)}>
              Unblock
            </Button>
          )}
        />
      </CardContent>
    </Card>
  );
}

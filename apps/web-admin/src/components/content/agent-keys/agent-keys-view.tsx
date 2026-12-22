"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Bot, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  Badge,
  Button,
  Card,
  CardContent,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@repo/ui";
import { revokeAgentKeyAction } from "@/actions/cms/agent-keys";
import { DataList, type DataColumn } from "@/components/shared/data-list";
import { LocalTime } from "@/components/shared/local-time";
import { PageHeader } from "@/components/shared/page/page-header";
import { useActionTransition } from "@/hooks/use-action-transition";
import type { AgentKeyRow } from "@/types/cms";
import { ConfirmButton } from "../confirm-button";
import { NewKeyDialog } from "./new-key-dialog";
import { WaitingProposals, type WaitingProposal } from "./waiting-proposals";

const STATE_LABELS: Record<AgentKeyRow["state"], string> = {
  works: "Works",
  ended: "Ended",
  off: "Turned off",
  "no admin": "Owner is no admin",
};

function TurnOff({ row }: { row: AgentKeyRow }) {
  const router = useRouter();
  const [pending, start] = useActionTransition();
  const turnOff = () =>
    start(async () => {
      const result = await revokeAgentKeyAction(row.id);
      if (result.error) return void toast.error(result.error);
      toast.success("Key turned off.");
      router.refresh();
    });
  return (
    <ConfirmButton
      title={`Turn off ${row.name}?`}
      description="The agent can't get in anymore, right away. What it made stays. You can't turn the key back on."
      confirmLabel="Turn off"
      onConfirm={turnOff}
    >
      <Button
        variant="ghost"
        size="icon"
        className="size-11 md:size-8"
        disabled={pending}
        aria-label={`Turn off ${row.name}`}
      >
        <Trash2 />
      </Button>
    </ConfirmButton>
  );
}

const COLUMNS: DataColumn<AgentKeyRow>[] = [
  {
    key: "name",
    header: "Key",
    mobile: "title",
    cell: (row) => (
      <span className="min-w-0">
        <span className="block truncate font-medium">{row.name}</span>
        <code className="block truncate text-xs font-normal text-muted-foreground">{row.start}…</code>
      </span>
    ),
  },
  {
    key: "state",
    header: "State",
    mobile: "badge",
    cell: (row) => (
      <Badge variant={row.state === "works" ? "default" : "outline"} className="text-xs">
        {STATE_LABELS[row.state]}
      </Badge>
    ),
  },
  { key: "owner", header: "Owner", cell: (row) => row.owner ?? "Unknown" },
  { key: "ends", header: "Works until", cell: (row) => <LocalTime iso={row.expiresAt} format="short" /> },
  {
    key: "used",
    header: "Last used",
    cell: (row) => (row.lastUsedAt ? <LocalTime iso={row.lastUsedAt} format="relative" /> : "Never"),
  },
];

/** The keys of every admin's AI agent, and the changes agents proposed that wait for an answer. */
export function AgentKeysView({ keys, proposals }: { keys: AgentKeyRow[]; proposals: WaitingProposal[] }) {
  const router = useRouter();
  const [making, setMaking] = useState(false);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="AI agents"
        description="With a key, an agent like Claude can prepare drafts and propose changes. A person reads and publishes them."
      >
        <Button className="h-11 md:h-9" onClick={() => setMaking(true)}>
          <Plus aria-hidden />
          New key
        </Button>
      </PageHeader>

      {proposals.length > 0 && <WaitingProposals proposals={proposals} />}

      {keys.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Bot />
            </EmptyMedia>
            <EmptyTitle>No keys yet</EmptyTitle>
            <EmptyDescription>Make one to let your agent write the first draft.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <Card className="py-0">
          <CardContent className="px-0 sm:px-2">
            <DataList
              rows={keys}
              rowKey={(row) => row.id}
              columns={COLUMNS}
              actions={(row) => (row.state === "works" || row.state === "no admin" ? <TurnOff row={row} /> : null)}
            />
          </CardContent>
        </Card>
      )}

      {making && (
        <NewKeyDialog
          onClose={() => {
            setMaking(false);
            router.refresh();
          }}
        />
      )}
    </div>
  );
}

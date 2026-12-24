"use client";

import { Input, Label } from "@repo/ui";
import type { IngestNode, IngestNodeCapacity } from "@repo/supabase/queries/ingest/nodes";
import { createIngestNodeAction, deleteIngestNodeAction, updateIngestNodeAction } from "@/actions/nodes/ingest";
import type { NodeKind } from "@/components/shared/nodes/node-kind";
import { NodesManageSection } from "@/components/shared/nodes/nodes-manage-section";
import { ingestNodeCapacitySchema } from "@/schemas/ingest-node";
import { formatMb } from "@/lib/format";

/** Compact summary of what install.sh self-reported at claim time. No health
 * column here (unlike OBS nodes) -- ingest-control never publishes its HTTP
 * port, so there's nothing for the admin's browser to reach and poll. */
function HardwareSummary({ node }: { node: IngestNode }) {
  return (
    <div className="text-xs">
      <p className="font-medium">
        {formatMb(node.ram_total_mb)} RAM · {node.cpu_cores ?? "—"} cores
      </p>
      <p className="text-muted-foreground">
        {node.public_ip ?? "no public IP"} · lan {node.lan_ip ?? "—"} · tailscale {node.tailscale_ip ?? "—"}
      </p>
    </div>
  );
}

function CapacityFields({ form, setForm }: { form: IngestNodeCapacity; setForm: (form: IngestNodeCapacity) => void }) {
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="ingest-node-max-sessions">Max concurrent sessions (optional)</Label>
        <Input
          id="ingest-node-max-sessions"
          type="number"
          inputMode="numeric"
          value={form.max_concurrent_sessions ?? ""}
          onChange={(e) =>
            setForm({ ...form, max_concurrent_sessions: e.target.value === "" ? null : Number(e.target.value) })
          }
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="ingest-node-public-hostname">Public domain (optional)</Label>
        <Input
          id="ingest-node-public-hostname"
          placeholder="ingest-01.streamwizard.org"
          inputMode="url"
          autoCapitalize="none"
          value={form.public_hostname ?? ""}
          onChange={(e) => setForm({ ...form, public_hostname: e.target.value === "" ? null : e.target.value })}
        />
        <p className="text-xs text-muted-foreground">
          Point a DNS record at this box, then set it here. Encoders connect to this domain
          instead of the raw IP. Leave blank to use the public IP.
        </p>
      </div>
    </>
  );
}

const INGEST_NODES: NodeKind<IngestNode, IngestNodeCapacity> = {
  title: "Ingest nodes",
  description: "SRT/SRTLA boxes running ingest-server.",
  addTitle: "Add ingest node",
  addDescription:
    "Name it and optionally cap how many concurrent sessions it should handle. Hardware details (RAM, CPU, storage, public IP, Tailscale IP, hostname) are self-reported by the node when you run the one-time install command you'll get after saving.",
  editTitle: "Edit ingest node",
  installDescription:
    "This is the only time the claim token will be shown. The node joins Tailscale automatically during install, so no auth key needs to be pasted in.",
  leftRunning: "sessions",
  namePlaceholder: "ingest-box-1",
  schema: ingestNodeCapacitySchema,
  emptyForm: { name: "", max_concurrent_sessions: null, public_hostname: null },
  formOf: (node) => ({
    name: node.name,
    max_concurrent_sessions: node.max_concurrent_sessions,
    public_hostname: node.public_hostname,
  }),
  Fields: CapacityFields,
  subline: (node) =>
    node.public_hostname && <span className="block text-xs font-normal break-all text-muted-foreground">{node.public_hostname}</span>,
  columns: [
    {
      key: "max",
      header: "Max sessions",
      className: "tabular-nums",
      cell: (node) => node.max_concurrent_sessions ?? "Unlimited",
    },
  ],
  hardware: (node) => <HardwareSummary node={node} />,
  create: createIngestNodeAction,
  update: updateIngestNodeAction,
  remove: deleteIngestNodeAction,
};

export function IngestNodesSection({ initialNodes, error }: { initialNodes: IngestNode[]; error: string | null }) {
  return <NodesManageSection kind={INGEST_NODES} initialNodes={initialNodes} error={error} />;
}

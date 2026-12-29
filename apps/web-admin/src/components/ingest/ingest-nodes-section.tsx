"use client";

import { Input, Label } from "@repo/ui";
import { isTailnetIpv4 } from "@repo/schemas/tailnet";
import type { NodeKeyState } from "@repo/supabase/queries/obs-nodes/node-keys";
import type { IngestNodeCapacity, ListedIngestNode } from "@repo/supabase/queries/ingest/nodes";
import { createIngestNodeAction, deleteIngestNodeAction, updateIngestNodeAction } from "@/actions/nodes/ingest";
import type { NodeKind } from "@/components/shared/nodes/node-kind";
import { NodesManageSection } from "@/components/shared/nodes/nodes-manage-section";
import { ingestNodeCapacitySchema } from "@/schemas/ingest-node";
import { formatMb } from "@/lib/format";

/** Compact summary of what install.sh self-reported at claim time. No health
 * column here (unlike OBS nodes) -- ingest-control never publishes its HTTP
 * port, so there's nothing for the admin's browser to reach and poll. */
function HardwareSummary({ node }: { node: ListedIngestNode }) {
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

/** The public domain, and the feed address when it isn't one a node may report now. */
function Addresses({ node }: { node: ListedIngestNode }) {
  return (
    <>
      {node.public_hostname && <span className="block text-xs font-normal break-all text-muted-foreground">{node.public_hostname}</span>}
      {node.tailscale_ip && !isTailnetIpv4(node.tailscale_ip) && (
        <span className="block text-xs font-normal text-amber-600 dark:text-amber-400">
          OBS fetches streams from <span className="font-mono break-all">{node.tailscale_ip}</span>, which isn&apos;t a Tailscale address
        </span>
      )}
    </>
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
        <Label htmlFor="ingest-node-nic-capacity">Network speed in Mbps (optional)</Label>
        <Input
          id="ingest-node-nic-capacity"
          type="number"
          inputMode="numeric"
          placeholder="1000"
          value={form.nic_capacity_mbps ?? ""}
          onChange={(e) => setForm({ ...form, nic_capacity_mbps: e.target.value === "" ? null : Number(e.target.value) })}
        />
        <p className="text-xs text-muted-foreground">
          The bandwidth alert counts with this. Leave blank for 1000 Mbps.
        </p>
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

const INGEST_NODES: NodeKind<ListedIngestNode, IngestNodeCapacity> = {
  title: "Ingest nodes",
  description: "SRT/SRTLA boxes running ingest-server.",
  addTitle: "Add ingest node",
  addDescription:
    "Name it and optionally cap how many concurrent sessions it should handle. Hardware details (RAM, CPU, storage, public IP, Tailscale IP, hostname) are self-reported by the node when you run the one-time install command you'll get after saving.",
  editTitle: "Edit ingest node",
  installDescription:
    "This is the only time the claim token will be shown. The node joins Tailscale automatically during install, so no auth key needs to be pasted in.",
  leftRunning: "sessions",
  keys: {
    of: "ingest",
    work: "streams",
    afterRevoke: "Streams that run on it now can go on until they end.",
    restart: "The ingest on the node restarts: streams that run on it stop and connect again, which can take half a minute.",
    runCommand: "Run the command on the node, in the folder with its docker-compose.yml and .env.",
  },
  namePlaceholder: "ingest-box-1",
  schema: ingestNodeCapacitySchema,
  emptyForm: { name: "", max_concurrent_sessions: null, nic_capacity_mbps: null, public_hostname: null },
  formOf: (node) => ({
    name: node.name,
    max_concurrent_sessions: node.max_concurrent_sessions,
    nic_capacity_mbps: node.nic_capacity_mbps ?? null,
    public_hostname: node.public_hostname,
  }),
  Fields: CapacityFields,
  subline: (node) => <Addresses node={node} />,
  columns: [
    {
      key: "max",
      header: "Max sessions",
      className: "tabular-nums",
      cell: (node) => node.max_concurrent_sessions ?? "Unlimited",
    },
  ],
  rowHref: (node) => `/ingest/${node.id}`,
  hardware: (node) => <HardwareSummary node={node} />,
  create: createIngestNodeAction,
  update: updateIngestNodeAction,
  remove: deleteIngestNodeAction,
};

export function IngestNodesSection(section: {
  initialNodes: ListedIngestNode[];
  initialKeyStates: Record<string, NodeKeyState> | null;
  error: string | null;
}) {
  return <NodesManageSection kind={INGEST_NODES} {...section} />;
}

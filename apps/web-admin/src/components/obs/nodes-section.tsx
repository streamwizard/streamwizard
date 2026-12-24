"use client";

import { Badge, Input, Label } from "@repo/ui";
import type { NodeKeyState } from "@repo/supabase/queries/obs-nodes/node-keys";
import type { ObsNode, ObsNodeCapacity } from "@repo/supabase/queries/obs-nodes/nodes";
import type { NodeHealthStatus } from "@/lib/nodes/node-health";
import { createNodeAction, deleteNodeAction, updateNodeAction } from "@/actions/nodes/obs";
import type { NodeKind } from "@/components/shared/nodes/node-kind";
import { NodesManageSection } from "@/components/shared/nodes/nodes-manage-section";
import { obsNodeCapacitySchema } from "@/schemas/obs-node";
import { formatMb } from "@/lib/format";
import { nodeHealthLabel, nodeHealthVariant } from "@/lib/nodes/node-ui";

/** Compact, two-line summary of what install.sh self-reported at claim time. */
function HardwareSummary({ node }: { node: ObsNode }) {
  return (
    <div className="text-xs">
      <p className="font-medium">
        {node.gpu_model ?? "GPU"}
        {node.total_vram_mb != null ? ` · ${formatMb(node.total_vram_mb)} VRAM` : ""}
      </p>
      <p className="text-muted-foreground">
        {formatMb(node.ram_total_mb)} RAM · {node.cpu_cores ?? "—"} cores · tailscale {node.tailscale_ip ?? "—"}
      </p>
    </div>
  );
}

function CapacityFields({ form, setForm }: { form: ObsNodeCapacity; setForm: (form: ObsNodeCapacity) => void }) {
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="node-api-url">API URL (optional)</Label>
        <Input
          id="node-api-url"
          placeholder="http://100.64.0.10:3000"
          inputMode="url"
          autoCapitalize="none"
          value={form.api_url ?? ""}
          onChange={(e) => setForm({ ...form, api_url: e.target.value })}
        />
        <p className="text-xs text-muted-foreground">
          Leave blank and the node fills this in with its Tailscale address when it links. Set it only
          to override that, e.g. a tunnel hostname for browsers outside the tailnet.
        </p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="node-max-instances">Max instances</Label>
        <Input
          id="node-max-instances"
          type="number"
          inputMode="numeric"
          value={form.max_instances}
          onChange={(e) => setForm({ ...form, max_instances: Number(e.target.value) })}
        />
      </div>
    </>
  );
}

const OBS_NODES: NodeKind<ObsNode, ObsNodeCapacity> = {
  title: "Nodes",
  description: "GPU hosts running obs-instance-manager.",
  addTitle: "Add node",
  addDescription:
    "Name it and cap how many instances it can run. Hardware details (GPU, VRAM, RAM, CPU, storage, hostname) and the API URL are self-reported by the node when you run the one-time install command you'll get after saving.",
  editTitle: "Edit node",
  installDescription: "This is the only time the claim token will be shown. Run this on the node to link it.",
  leftRunning: "instances",
  keys: {
    of: "obs",
    work: "instances",
    afterRevoke:
      "OBS instances that run on it now keep running. They lose access to their files within an hour, and get no streams from the StreamWizard Live app until they start again.",
    restart: "The manager on the node restarts for a few seconds. OBS instances keep running.",
    runCommand: "Run the command on the node.",
  },
  namePlaceholder: "gpu-box-1",
  schema: obsNodeCapacitySchema,
  emptyForm: { name: "", max_instances: 10, api_url: "" },
  formOf: (node) => ({ name: node.name, max_instances: node.max_instances, api_url: node.api_url ?? "" }),
  Fields: CapacityFields,
  subline: (node) => (
    <span className="block font-mono text-xs font-normal break-all text-muted-foreground">{node.api_url ?? "no API URL"}</span>
  ),
  columns: [{ key: "max", header: "Max instances", className: "tabular-nums", cell: (node) => node.max_instances }],
  hardware: (node) => <HardwareSummary node={node} />,
  rowHref: (node) => `/obs/${node.id}`,
  create: createNodeAction,
  update: updateNodeAction,
  remove: deleteNodeAction,
};

export function NodesSection({
  healthByNodeId,
  ...section
}: {
  initialNodes: ObsNode[];
  initialKeyStates: Record<string, NodeKeyState> | null;
  error: string | null;
  healthByNodeId: Record<string, NodeHealthStatus>;
}) {
  const kind: typeof OBS_NODES = {
    ...OBS_NODES,
    columns: [
      {
        // Probed once when the page loaded. The Fleet tab has the refreshing view.
        key: "health",
        header: "Health at load",
        cell: (node) => {
          const health = healthByNodeId[node.id] ?? "unreachable";
          return <Badge variant={nodeHealthVariant(health)}>{nodeHealthLabel(health)}</Badge>;
        },
      },
      ...OBS_NODES.columns,
    ],
  };
  return <NodesManageSection kind={kind} {...section} />;
}

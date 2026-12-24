"use client";

import { useState } from "react";
import { toast } from "sonner";
import { KeyRound, Pencil, Trash2 } from "lucide-react";
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@repo/ui";
import type { NodeKeyState } from "@repo/supabase/queries/obs-nodes/node-keys";
import { DataList, type DataColumn } from "@/components/shared/data-list";
import { LocalTime } from "@/components/shared/local-time";
import { NodeFormDialog } from "@/components/shared/nodes/node-form-dialog";
import { NodeKeyDialog } from "@/components/shared/nodes/node-key-dialog";
import type { ManagedNode, NodeKind } from "@/components/shared/nodes/node-kind";
import { DeleteNodeDialog, NodeCommandCard, type NodeCommand } from "@/components/shared/nodes/node-manage-kit";
import { useAwaitedRequest } from "@/hooks/use-awaited-request";
import { nodeStatusVariant } from "@/lib/nodes/node-ui";

interface NodesManageSectionProps<Node, Form> {
  kind: NodeKind<Node, Form>;
  initialNodes: Node[];
  /** Per node id. Null when they couldn't be read. */
  initialKeyStates: Record<string, NodeKeyState> | null;
  error: string | null;
}

/** What to know about a node's key, next to its link status. */
function keyNote(status: string, key: NodeKeyState | undefined): string | null {
  if (status === "disabled") return "Key revoked";
  if (status === "pending") return key ? "Waits for its new key" : null;
  return key?.replacementWaits ? "New key not used yet" : null;
}

/** The Manage tab of the OBS and the ingest page: the list, and add, edit, delete and the node's key. */
export function NodesManageSection<Node extends ManagedNode, Form extends { name: string }>({
  kind,
  initialNodes,
  initialKeyStates,
  error,
}: NodesManageSectionProps<Node, Form>) {
  const [nodes, setNodes] = useState(initialNodes);
  const [keyStates, setKeyStates] = useState(initialKeyStates ?? {});
  const [command, setCommand] = useState<(NodeCommand & { nodeId: string }) | null>(null);

  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState(kind.emptyForm);
  const [creating, runCreate] = useAwaitedRequest();

  const [editingNode, setEditingNode] = useState<Node | null>(null);
  const [editForm, setEditForm] = useState(kind.emptyForm);
  const [saving, runSave] = useAwaitedRequest();

  const [deletingNode, setDeletingNode] = useState<Node | null>(null);
  const [deleting, runDelete] = useAwaitedRequest();

  const [keyNode, setKeyNode] = useState<Node | null>(null);

  if (error) {
    return <p className="text-destructive text-sm">{error}</p>;
  }

  const openCreate = () => {
    setCreateForm(kind.emptyForm);
    setIsCreateOpen(true);
  };

  const handleCreate = async () => {
    const result = await runCreate(() => kind.create(createForm));
    if (!result) return;
    if (!result.data) return void toast.error(result.error ?? "Couldn't create that node. Try again.");
    const { node, installCommand } = result.data;
    setNodes((prev) => [node, ...prev]);
    setIsCreateOpen(false);
    setCommand({
      nodeId: node.id,
      title: "Install command: copy it now",
      description: kind.installDescription,
      command: installCommand,
    });
  };

  const openEdit = (node: Node) => {
    setEditingNode(node);
    setEditForm(kind.formOf(node));
  };

  const handleEdit = async () => {
    if (!editingNode) return;
    const result = await runSave(() => kind.update(editingNode.id, editForm));
    if (!result) return;
    const { data: saved, error } = result;
    if (!saved) return void toast.error(error ?? "Couldn't update that node. Try again.");
    setNodes((prev) => prev.map((n) => (n.id === saved.id ? saved : n)));
    setEditingNode(null);
    toast.success("Node updated.");
  };

  const handleDelete = async (id: string) => {
    const result = await runDelete(() => kind.remove(id));
    if (!result) return;
    if (result.error) return void toast.error(result.error);
    setNodes((prev) => prev.filter((n) => n.id !== id));
    setDeletingNode(null);
    toast.success("Node deleted.");
  };

  const setStatus = (id: string, status: string) => {
    setNodes((prev) => prev.map((n) => (n.id === id ? { ...n, status } : n)));
    setKeyNode(null);
  };

  const handleRevoked = (id: string) => {
    setStatus(id, "disabled");
    setKeyStates((prev) => Object.fromEntries(Object.entries(prev).filter(([nodeId]) => nodeId !== id)));
    // A command for this node that is still on the screen holds a key that just ended.
    setCommand((shown) => (shown?.nodeId === id ? null : shown));
  };

  const handleReplaced = ({ id, name }: ManagedNode, { status, command }: { status: "linked" | "pending"; command: string }) => {
    setStatus(id, status);
    setKeyStates((prev) => ({
      ...prev,
      [id]: { since: prev[id]?.since ?? new Date().toISOString(), replacementWaits: status === "linked" },
    }));
    setCommand({
      nodeId: id,
      title: `New key for ${name}: copy the command now`,
      description: `This is the only time the key is shown. ${kind.keys.runCommand} Lost it? Make another one: the lost key then stops working.`,
      command,
    });
  };

  /** A node that never ran its install command has no key and no hardware to show. */
  const isInstalled = (node: Node) => node.status !== "pending" || node.id in keyStates;

  const columns: DataColumn<Node>[] = [
    {
      key: "name",
      header: "Name",
      mobile: "title",
      className: "max-w-64 whitespace-normal",
      cell: (node) => (
        <>
          <span className="font-medium">{node.name}</span>
          {kind.subline(node)}
        </>
      ),
    },
    {
      key: "status",
      header: "Link status",
      mobile: "badge",
      cell: (node) => {
        const note = keyNote(node.status, keyStates[node.id]);
        return (
          <>
            <Badge variant={nodeStatusVariant(node.status)}>{node.status}</Badge>
            {note && <span className="mt-1 block text-xs text-muted-foreground">{note}</span>}
          </>
        );
      },
    },
    ...kind.columns,
    {
      key: "hardware",
      header: "Hardware",
      className: "hidden min-w-44 whitespace-normal @5xl:table-cell",
      headClassName: "hidden @5xl:table-cell",
      cell: (node) =>
        isInstalled(node) ? kind.hardware(node) : <span className="text-xs text-muted-foreground">Not linked yet</span>,
    },
    {
      key: "created",
      header: "Created",
      mobile: "hidden",
      className: "hidden text-muted-foreground @7xl:table-cell",
      headClassName: "hidden @7xl:table-cell",
      cell: (node) => <LocalTime iso={node.created_at} format="date" />,
    },
  ];

  return (
    <div className="space-y-4">
      {command && <NodeCommandCard {...command} onDismiss={() => setCommand(null)} />}

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 px-4 sm:px-6">
          <div className="min-w-0">
            <CardTitle>{kind.title}</CardTitle>
            <CardDescription>{kind.description}</CardDescription>
            {!initialKeyStates && <p className="mt-1 text-sm text-destructive">Couldn&apos;t load the state of the keys. Reload the page.</p>}
          </div>
          <Button className="h-11 md:h-9" onClick={openCreate}>
            Add node
          </Button>
        </CardHeader>
        {/* Phone cards run edge to edge; the table keeps the card's padding. */}
        <CardContent className="px-0 sm:px-6">
          {nodes.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-muted-foreground">No nodes yet. Add one to get its install command.</p>
          ) : (
            <DataList
              rows={nodes}
              rowKey={(node) => node.id}
              rowHref={kind.rowHref}
              columns={columns}
              actions={(node) => (
                <div className="flex flex-wrap items-center gap-2 @2xl:flex-nowrap @2xl:justify-end">
                  <Button size="sm" variant="outline" className="h-11 md:h-8" onClick={() => openEdit(node)}>
                    <Pencil aria-hidden="true" />
                    Edit
                  </Button>
                  {isInstalled(node) && (
                    <Button size="sm" variant="outline" className="h-11 md:h-8" onClick={() => setKeyNode(node)}>
                      <KeyRound aria-hidden="true" />
                      Key
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-11 text-destructive hover:text-destructive md:h-8"
                    onClick={() => setDeletingNode(node)}
                  >
                    <Trash2 aria-hidden="true" />
                    Delete
                  </Button>
                </div>
              )}
            />
          )}
        </CardContent>
      </Card>

      <NodeFormDialog
        open={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        title={kind.addTitle}
        description={kind.addDescription}
        kind={kind}
        form={createForm}
        setForm={setCreateForm}
        submitLabel="Create node"
        pendingLabel="Creating…"
        pending={creating}
        onSubmit={handleCreate}
      />

      <NodeFormDialog
        open={!!editingNode}
        onClose={() => setEditingNode(null)}
        title={kind.editTitle}
        description="Update this node's capacity settings."
        kind={kind}
        form={editForm}
        setForm={setEditForm}
        submitLabel="Save changes"
        pendingLabel="Saving…"
        pending={saving}
        onSubmit={handleEdit}
      />

      <NodeKeyDialog
        node={keyNode}
        keyState={keyNode ? keyStates[keyNode.id] : undefined}
        kind={kind}
        onClose={() => setKeyNode(null)}
        onRevoked={handleRevoked}
        onReplaced={handleReplaced}
      />

      <DeleteNodeDialog
        node={deletingNode}
        leftRunning={kind.leftRunning}
        pending={deleting}
        onClose={() => setDeletingNode(null)}
        onDelete={handleDelete}
      />
    </div>
  );
}

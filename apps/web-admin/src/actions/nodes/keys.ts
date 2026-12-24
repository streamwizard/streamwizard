"use server";

import { z } from "zod";
import { guidSchema } from "@repo/schemas/ids";
import { listNodeKeyStates, replaceNodeKey, revokeNodeKeys, type KeyedNode, type NodeKeyState } from "@repo/supabase/queries/obs-nodes/node-keys";
import { revalidatePath } from "next/cache";
import { toActionError, toDataError, type DataResult } from "@/lib/actions/action-error";
import { logged } from "@/lib/admin-log/logged";
import { FORBIDDEN, tryAdminContext } from "@/lib/auth/admin-context";
import { generateNodeKey, replaceKeyCommand } from "@/lib/nodes/node-key-command";
import { revokeIngestNodeWsSockets } from "@/lib/ws-revoke";

// The key a node signs in to rest-api with, for both kinds of node. How a
// replacement takes over from the old key: queries/obs-nodes/node-keys.ts.

const kindSchema = z.enum(["obs", "ingest"]);
const nodeSchema = z.object({ kind: kindSchema, nodeId: guidSchema });

const NODE_NOT_FOUND = "Node not found.";
const PAGES = { obs: "/obs", ingest: "/ingest" } as const satisfies Record<KeyedNode, string>;
const LOG = { obs: "nodes", ingest: "ingest-nodes" } as const satisfies Record<KeyedNode, string>;

export async function listNodeKeyStatesAction(kind: KeyedNode): Promise<DataResult<Record<string, NodeKeyState>>> {
  const ctx = await tryAdminContext();
  if (!ctx) return { data: null, error: FORBIDDEN };
  const parsed = kindSchema.safeParse(kind);
  if (!parsed.success) return { data: null, error: NODE_NOT_FOUND };
  try {
    return { data: await listNodeKeyStates(ctx.adminClient, parsed.data), error: null };
  } catch (err) {
    return toDataError(err, "node-keys.list", "Couldn't load the keys. Try again?");
  }
}

export async function revokeNodeKeyAction(input: { kind: KeyedNode; nodeId: string }): Promise<{ error: string | null }> {
  const ctx = await tryAdminContext();
  if (!ctx) return { error: FORBIDDEN };
  const parsed = nodeSchema.safeParse(input);
  if (!parsed.success) return { error: NODE_NOT_FOUND };
  const { kind, nodeId } = parsed.data;

  try {
    const revoked = await logged(ctx.userId, `${LOG[kind]}.revoke-key`, { target: nodeId }, () =>
      revokeNodeKeys(ctx.adminClient, kind, nodeId),
    );
    if (!revoked) return { error: NODE_NOT_FOUND };
    // Its live socket ends now instead of at ws-server's next check.
    if (kind === "ingest") await revokeIngestNodeWsSockets(nodeId);
    revalidatePath(PAGES[kind]);
    return { error: null };
  } catch (err) {
    return toActionError(err, "node-keys.revoke", "Couldn't revoke that key. Try again?", { kind, nodeId });
  }
}

/** Makes a new key next to the one in use. The key is in the command, and nowhere else. */
export async function replaceNodeKeyAction(input: {
  kind: KeyedNode;
  nodeId: string;
}): Promise<DataResult<{ status: "linked" | "pending"; command: string }>> {
  const ctx = await tryAdminContext();
  if (!ctx) return { data: null, error: FORBIDDEN };
  const parsed = nodeSchema.safeParse(input);
  if (!parsed.success) return { data: null, error: NODE_NOT_FOUND };
  const { kind, nodeId } = parsed.data;

  try {
    const { key, keyHash } = generateNodeKey();
    const status = await logged(ctx.userId, `${LOG[kind]}.replace-key`, { target: nodeId }, () =>
      replaceNodeKey(ctx.adminClient, kind, nodeId, keyHash),
    );
    if (!status) return { data: null, error: "This node isn't installed yet. Run its install command first." };
    revalidatePath(PAGES[kind]);
    return { data: { status, command: replaceKeyCommand(kind, key) }, error: null };
  } catch (err) {
    return toDataError(err, "node-keys.replace", "Couldn't make a new key. Try again?", { kind, nodeId });
  }
}

import type { LiveIngestNode } from "@repo/supabase/queries/ingest/regions";
import { env } from "@/env";
import { boundNode, pickIngestNode } from "@/modules/live-sessions/regions";
import type { LiveIngestEndpoint } from "@/schemas/env";

// The ingest node a plugin's session is on. The phone and the plugin of one
// account have to meet on one node, so the plugin follows the phone.
// `phoneNodeIds` are the nodes of the account's open phone sessions, newest
// first.

const takesPlugins = (node: LiveIngestNode): boolean => node.plugin !== null;

export interface PluginTarget {
  /** Where the plugin connects. Empty when there is nowhere to connect to. */
  ingest: LiveIngestEndpoint[];
  /** The node the session is bound to. null for a session on LIVE_PLUGIN_INGEST_ENDPOINTS. */
  nodeId: string | null;
}

/**
 * Where a new plugin session connects: the phone's node, else a node in the
 * first region. LIVE_PLUGIN_INGEST_ENDPOINTS when no node takes plugins.
 */
export function pickPluginTarget(nodes: LiveIngestNode[], phoneNodeIds: string[]): PluginTarget {
  const pluginNodes = nodes.filter(takesPlugins);
  const node = boundNode(pluginNodes, phoneNodeIds) ?? pickIngestNode(pluginNodes, undefined);
  if (!node?.plugin) return { ingest: env.LIVE_PLUGIN_INGEST_ENDPOINTS, nodeId: null };
  return { ingest: [node.plugin], nodeId: node.id };
}

/**
 * Whether a session on `nodeId` belongs on another node by now: its node takes
 * no plugins anymore, or the phone is on another one that does (both sides
 * started at the same moment). A session without a node moves as soon as there
 * is one to move to.
 */
export function belongsOnOtherNode(nodes: LiveIngestNode[], nodeId: string | null, phoneNodeIds: string[]): boolean {
  const pluginNodes = nodes.filter(takesPlugins);
  if (nodeId === null) return pluginNodes.some((node) => !node.maintenance);
  if (!pluginNodes.some((node) => node.id === nodeId)) return true;
  const phoneNode = boundNode(pluginNodes, phoneNodeIds);
  return phoneNode !== null && phoneNode.id !== nodeId;
}

import { env } from "@/env";

type NodeKind = "obs" | "ingest";

/** The variable holding each kind of node's own token: write-only on that kind's bucket. */
const NODE_TOKEN_VARIABLE = {
  obs: "INFLUXDB_OBS_NODE_TOKEN",
  ingest: "INFLUXDB_INGEST_NODE_TOKEN",
} as const satisfies Record<NodeKind, keyof typeof env>;

export interface NodeInfluxTarget {
  url: string;
  org: string;
  token: string;
}

/**
 * Where a claimed node of this kind writes its metrics, with the token for
 * that kind of node. Null when this environment has no InfluxDB or no token
 * for that kind: the claim then leaves the metrics settings out and the node
 * runs without metrics. rest-api's own INFLUXDB_TOKEN is never part of it.
 */
export function nodeInfluxTarget(kind: NodeKind): NodeInfluxTarget | null {
  const token = env[NODE_TOKEN_VARIABLE[kind]];
  if (!env.INFLUXDB_URL || !env.INFLUXDB_ORG || !token) return null;
  return { url: env.INFLUXDB_URL, org: env.INFLUXDB_ORG, token };
}

/** The node token variables that are not set although InfluxDB is: nodes of
 *  those kinds get no metrics settings when they are claimed. */
export function unsetNodeInfluxTokens(): string[] {
  if (!env.INFLUXDB_URL || !env.INFLUXDB_ORG) return [];
  return Object.values(NODE_TOKEN_VARIABLE).filter((name) => !env[name]);
}

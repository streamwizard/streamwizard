import { spyOn } from "bun:test";
import type { NodeTokenInput } from "@repo/node-token";
import * as sentry from "@repo/sentry";
import type { UserInstanceNode } from "@repo/supabase/queries/obs-nodes/instances";
import type { CloudObsDeps } from "@/modules/live-sessions/cloud-obs-node";

// Instances and a node in memory, for the Cloud OBS tests of this folder.

export const USER = "4e440000-0000-4000-8000-000000000001";
export const TOKEN = "SECRET-NODE-TOKEN";

export const instance = (id: string, status: string, extra: Partial<UserInstanceNode> = {}): UserInstanceNode => ({
  id,
  status,
  updatedAt: "2026-12-01T00:00:00Z",
  nodeId: `node-${id}`,
  apiUrl: `https://${id}.example.test/`,
  ...extra,
});

/** Everything given to reportError. */
export const reports: { error: unknown; action: string; ids: unknown }[] = [];
spyOn(sentry, "reportError").mockImplementation((error, action, ids) => void reports.push({ error, action, ids }));

/** What a call signed and sent to a node. Empty it in beforeEach. */
export const signed: NodeTokenInput[] = [];
export const sent: { url: string; init: RequestInit }[] = [];

/** `node` answers the calls to the instances' nodes. */
export function depsFor(
  instances: UserInstanceNode[],
  node: () => Response | Promise<Response>,
  extra: Partial<CloudObsDeps> = {},
): CloudObsDeps {
  return {
    listInstances: async (userId) => (userId === USER ? instances : []),
    hasAccess: async () => true,
    mayControl: async () => true,
    sign: async (input) => {
      signed.push(input);
      return TOKEN;
    },
    fetch: async (url, init) => {
      sent.push({ url, init });
      return node();
    },
    ...extra,
  };
}
export const fails = async (): Promise<never> => {
  throw new Error("database down");
};
export const answers =
  (status: number, body: unknown = {}, headers: Record<string, string> = {}) =>
  () =>
    Response.json(body, { status, headers });

/** What something in front of a node answers instead of it. */
export const page = (status: number) => () =>
  new Response("<html>error code: 1010</html>", { status, headers: { "Content-Type": "text/html" } });

export function resetCloudObs(): void {
  for (const list of [reports, signed, sent]) list.length = 0;
}

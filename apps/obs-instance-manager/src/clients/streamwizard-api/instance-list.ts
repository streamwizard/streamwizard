// Apart from instances.ts: services/cache/instance-cache.ts reads this list, and
// the mutations there clear that cache.
import type { Instance } from "@/types";
import { StreamwizardApi } from "./client";

/** Every instance hosted on this node. */
export async function listNodeInstances(): Promise<Instance[]> {
  const res = await StreamwizardApi.get<Instance[]>("/api/obs-nodes/instances");
  return res.data;
}

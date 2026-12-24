import type { CloudObsPlanLimits } from "@repo/obs-node-contract/plan-limits";
import { StreamwizardApi, pathSegment } from "./client";

export async function getSubscriptionLimits(subscriptionId: string): Promise<CloudObsPlanLimits> {
  const res = await StreamwizardApi.get<CloudObsPlanLimits>(`/api/obs-nodes/subscriptions/${pathSegment(subscriptionId)}/limits`);
  return res.data;
}

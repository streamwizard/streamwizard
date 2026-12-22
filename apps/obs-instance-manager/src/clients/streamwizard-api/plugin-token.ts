// The cloud OBS plugin's token (SWIRL-221). rest-api issues one per container:
// a new one replaces the old, and stop revokes it. Never cache it (a new
// container must get a fresh one) and never log it.
import { StreamwizardApi, pathSegment } from "./client";

/** POST .../plugin-token: a fresh `swlp_` token; the old one stops working. */
export async function apiIssuePluginToken(instanceId: string): Promise<string> {
  const res = await StreamwizardApi.post<{ token: string }>(
    `/api/obs-nodes/instances/${pathSegment(instanceId)}/plugin-token`,
  );
  return res.data.token;
}

/** DELETE .../plugin-token: idempotent (204 with or without a token). */
export async function apiRevokePluginToken(instanceId: string): Promise<void> {
  await StreamwizardApi.delete(`/api/obs-nodes/instances/${pathSegment(instanceId)}/plugin-token`);
}

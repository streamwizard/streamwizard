// The plugin token is a nice-to-have for a start: without it OBS runs, only
// the StreamWizard plugin cannot sign in. So a failed issue starts the
// container without one instead of failing the whole start (plan §9).
import { apiIssuePluginToken } from "@/clients/streamwizard-api/plugin-token";
import { log } from "@/utils/logger";

export async function issuePluginTokenOrNull(instanceId: string): Promise<string | null> {
  try {
    const token = await apiIssuePluginToken(instanceId);
    if (typeof token === "string" && token.startsWith("swlp_")) return token;
    log("warn", "plugin token response malformed, starting without plugin token", { instanceId });
  } catch (err: any) {
    // Status only: the error carries nothing secret, but keep it fixed.
    log("warn", "plugin token issue failed, starting without plugin token", {
      instanceId,
      status: err?.response?.status ?? null,
    });
  }
  return null;
}

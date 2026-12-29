"use client";

import { useCallback, useEffect, useState } from "react";
import { TriangleAlert } from "lucide-react";
import { Alert, AlertDescription, AlertTitle, Badge } from "@repo/ui";
import { AutoSwitcherForm, mintWsUrl, useObsWebSocket } from "@repo/obs-web";
import type { AutoSwitcherFormValues } from "@repo/schemas/auto-switcher/form";
import { getInstanceObsWsPasswordAdminAction } from "@/actions/nodes/obs";
import { adminNodeToken } from "@/lib/nodes/node-token";
import { clearSceneOverrideForUser, setSceneOverrideForUser, upsertAutoSwitcherConfigForUser } from "@/actions/nodes/auto-switcher";
import { requestFailureMessage } from "@/lib/actions/guard-request";
import type { DataResult } from "@/lib/actions/action-error";
import type { IngestStreamKey } from "@repo/supabase/queries/ingest/ingest";
import type { AutoSwitcherConfigRow } from "@repo/supabase/queries/irl/auto-switcher";

interface SwitcherSettingsProps {
  /** Owner of the config — the instance's user. */
  userId: string;
  instanceId: string;
  apiUrl: string | null;
  instanceRunning: boolean;
  initialConfig: AutoSwitcherConfigRow | null;
  streamKeys: IngestStreamKey[];
}

/** The form writes every setting, so without the saved ones there is no form. */
export function InstanceSwitcherTab({
  config,
  streamKeys,
  ...props
}: Omit<SwitcherSettingsProps, "initialConfig" | "streamKeys"> & {
  config: DataResult<AutoSwitcherConfigRow>;
  streamKeys: DataResult<IngestStreamKey[]>;
}) {
  const error = config.error ?? streamKeys.error;
  if (error !== null) {
    return (
      <Alert>
        <TriangleAlert aria-hidden />
        <AlertTitle>Settings unavailable</AlertTitle>
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    );
  }
  return <SwitcherSettings {...props} initialConfig={config.data} streamKeys={streamKeys.data ?? []} />;
}

/** The form shows an action's error in place, so a request that failed on the way becomes one. */
async function answered<T>(job: () => Promise<T>): Promise<T | { ok: false; error: string }> {
  try {
    return await job();
  } catch (error) {
    return { ok: false, error: requestFailureMessage(error) };
  }
}

// Admin view of a user's auto-switcher settings. Scene pickers ride an obsws
// session opened through the node's admin proxy — they only populate while the
// instance is running; the form itself works either way (uuids are stored).
function SwitcherSettings({ userId, instanceId, apiUrl, instanceRunning, initialConfig, streamKeys }: SwitcherSettingsProps) {
  const [obsWsPassword, setObsWsPassword] = useState<string | null>(null);

  useEffect(() => {
    if (!instanceRunning || !apiUrl) return;
    getInstanceObsWsPasswordAdminAction(instanceId).then(({ data }) => {
      if (data) setObsWsPassword(data.password);
    });
  }, [instanceId, instanceRunning, apiUrl]);

  const getWsUrl = useCallback(() => {
    if (!apiUrl) return Promise.reject(new Error("Node has no API URL."));
    return mintWsUrl(apiUrl, {
      ticketPath: `/admin/instances/${instanceId}/ws-ticket`,
      wsPath: `/admin/instances/${instanceId}/obsws`,
      scope: "obsws",
      getToken: () => adminNodeToken({ instanceId }, "admin:ws-ticket"),
    });
  }, [apiUrl, instanceId]);

  const obs = useObsWebSocket({
    getWsUrl: instanceRunning && apiUrl && obsWsPassword ? getWsUrl : null,
    password: obsWsPassword,
  });

  const obsConnected = obs.status === "open";

  return (
    // min-w-0: the form comes from the shared package and must not widen the page on a phone.
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <Badge variant={obsConnected ? "default" : "outline"} className="shrink-0">
          {obsConnected ? "OBS connected" : "OBS offline"}
        </Badge>
        {!obsConnected && <span>Scene pickers need the instance&apos;s OBS running. Saved scene names still show below.</span>}
      </div>
      <AutoSwitcherForm
        initialConfig={initialConfig}
        scenes={obs.scenes}
        sceneItems={obs.sceneItems}
        cameras={streamKeys}
        obsConnected={obsConnected}
        onSave={(values: AutoSwitcherFormValues) => answered(() => upsertAutoSwitcherConfigForUser(userId, values))}
        onHold={(...hold) => answered(() => setSceneOverrideForUser(userId, ...hold))}
        onRelease={() => answered(() => clearSceneOverrideForUser(userId))}
      />
    </div>
  );
}

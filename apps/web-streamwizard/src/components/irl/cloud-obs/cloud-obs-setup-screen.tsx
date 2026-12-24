"use client";

import type { IngestStreamKey } from "@repo/supabase/queries/ingest/ingest";
import { FeatureDisabledBanner } from "@/components/shared/feature-disabled-banner";
import { ObsLoadError } from "@/components/shared/obs/obs-load-error";
import { ObsSetupStepper } from "@/components/irl/obs-setup-stepper";
import { ObsDesktopPreview } from "@/components/irl/obs-desktop-preview";
import { ALERTS_SCENE_NAME } from "@/lib/obs/obs-irl";
import type { useObsWebSocket } from "@repo/obs-web";
import type { ObsFlowState } from "@/components/shared/obs/obs-flow-state";
import { ObsSetupStatusBadge } from "@/components/shared/obs/obs-status-badge";

type ObsConnection = ReturnType<typeof useObsWebSocket>;

/**
 * First-run screen: the guided stepper that walks a streamer from "no ingest
 * key, no container" to "OBS open with their feed wired in". Shown until they
 * finish or skip the last step — see `onboardingFlow` in the page component.
 */
export function CloudObsSetupScreen({
  canInteract,
  needsTwitchScopes,
  flow,
  obs,
  instanceId,
  containerStatus,
  ingestKeys,
  launching,
  launchError,
  loadError,
  onRetryLoad,
  togglingContainer,
  hasOpenedViewer,
  ingestWired,
  onKeyCreated,
  onLaunch,
  onStartContainer,
  onOpenViewer,
  onFinishSetup,
}: {
  canInteract: boolean;
  needsTwitchScopes: boolean;
  flow: ObsFlowState;
  obs: ObsConnection;
  instanceId: string | null;
  containerStatus: "running" | "stopped" | "unknown";
  ingestKeys: IngestStreamKey[];
  launching: boolean;
  launchError: string | null;
  loadError: string | null;
  onRetryLoad: () => void;
  togglingContainer: boolean;
  hasOpenedViewer: boolean;
  /** The "IRL" scene already holds the StreamWizard ingest source. */
  ingestWired: boolean;
  onKeyCreated: (key: IngestStreamKey) => void;
  onLaunch: () => void;
  onStartContainer: () => void;
  onOpenViewer: () => void;
  onFinishSetup: () => void;
}) {
  return (
    <div className="w-full space-y-6">
      {!canInteract && <FeatureDisabledBanner />}
      {loadError && <ObsLoadError message={loadError} onRetry={onRetryLoad} />}

      <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
        <ObsDesktopPreview
          instanceId={instanceId}
          status={obs.status === "open" ? "connected" : flow.inLaunchFlow || flow.isReconnecting ? "booting" : "offline"}
          onOpen={onOpenViewer}
        />
        <div className="flex-1 space-y-4">
          <div className="flex items-center gap-3 flex-wrap">
            <h2 className="text-lg font-semibold">Cloud OBS</h2>
            <ObsSetupStatusBadge obsOpen={obs.status === "open"} flow={flow} />
          </div>
          <ObsSetupStepper
            canInteract={canInteract}
            twitchConnected={!needsTwitchScopes}
            hasKey={ingestKeys.length > 0}
            onKeyCreated={onKeyCreated}
            instanceId={instanceId}
            containerStatus={containerStatus}
            launching={launching}
            togglingContainer={togglingContainer}
            launchError={launchError}
            loadFailed={loadError !== null}
            onLaunch={onLaunch}
            onStartContainer={onStartContainer}
            obsStatus={obs.status}
            isBooting={flow.isBooting}
            hasTimedOut={flow.hasTimedOut}
            onReconnect={obs.reconnect}
            ingestWired={ingestWired}
            hasOpenedViewer={hasOpenedViewer}
            onOpenViewer={onOpenViewer}
            scenes={obs.filteredScenes}
            alertSceneItems={obs.sceneItems[ALERTS_SCENE_NAME] ?? []}
            onAddAlertSource={obs.addBrowserSourceToScene}
            onAddAlertSourceClone={obs.addSourceCloneToScene}
            onFinishSetup={onFinishSetup}
          />
        </div>
      </div>
    </div>
  );
}

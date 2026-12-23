"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { mintWsUrl, useObsWebSocket } from "@repo/obs-web";
import type { ObsInstanceLifecyclePayload } from "@repo/types/overlay-ws";
import { getInstanceNodeApiUrlAction, getInstanceObsWsPasswordAction } from "@/actions/obs/nodes";
import { type InstanceLookup, lookUpInstance, missedLifecycleEvent } from "@/hooks/obs/instance-lookup";
import { useObsLifecycleNotifications } from "@/hooks/obs/use-obs-lifecycle-notifications";
import { nodeToken } from "@/lib/obs/node-token";

export type ContainerStatus = "running" | "stopped" | "unknown";

/**
 * The streamer's cloud-OBS container as a session: which instance is theirs,
 * whether it's running, and a live obs-websocket connection to it.
 *
 * Shared by the desktop dashboard and the phone deck — both need the same
 * "find my instance, load its node URL + password, connect, and keep up with
 * starts and stops from other devices" behaviour. What differs (launching a
 * first container, deck-only reconnect-on-wake) stays in the callers.
 */
export function useObsInstanceSession() {
  const [instanceId, setInstanceId] = useState<string | null>(null);
  const [apiUrl, setApiUrl] = useState<string | null>(null);
  const [obsWsPassword, setObsWsPassword] = useState<string | null>(null);
  const [containerStatus, setContainerStatus] = useState<ContainerStatus>("unknown");
  const [loadError, setLoadError] = useState<string | null>(null);
  // True from a start, here or on another device, until OBS answers. Tells the
  // wait for a box that boots from a connection that is only coming back.
  const [justStarted, setJustStarted] = useState(false);

  // Only toast "OBS connected" for a connect the user initiated from this page,
  // not the passive connect when the page loads against an already-running box.
  const awaitingConnectRef = useRef(false);
  // The latest values for work that started in an earlier render.
  const shownRef = useRef({ instanceId, containerStatus });
  useEffect(() => {
    shownRef.current = { instanceId, containerStatus };
  }, [instanceId, containerStatus]);
  // True from a local launch/start/restart until the next lifecycle event, so
  // the event our own action produces doesn't fire a second (external) toast.
  const selfInitiatedRef = useRef(false);

  // Everything the page needs to reach an instance; the OBS hook connects once
  // it is set.
  const trackInstance = useCallback((instance: { id: string; apiUrl: string; password: string }) => {
    setInstanceId(instance.id);
    setApiUrl(instance.apiUrl);
    setObsWsPassword(instance.password);
    setLoadError(null);
  }, []);

  // Loads a specific instance's node API URL + OBS WS password into state
  // (also setting instanceId). Shared by the initial load and the lifecycle
  // handler below, which uses it to adopt an instance started on another
  // device while this one was tracking none.
  const hydrateInstance = useCallback(
    async (id: string) => {
      setInstanceId(id);
      // A rejected call (no connection) loads nothing, like one that returns an error.
      const [node, password] = await Promise.all([
        getInstanceNodeApiUrlAction(id).catch(() => null),
        getInstanceObsWsPasswordAction(id).catch(() => null),
      ]);
      if (!node?.data || !password?.data) {
        setLoadError("Couldn't load your container info. Try again?");
        return;
      }
      trackInstance({ id, apiUrl: node.data.apiUrl, password: password.data.password });
    },
    [trackInstance],
  );

  // Takes over the most recent instance regardless of status -- a stopped
  // instance still needs to be picked up so the page offers Start instead of
  // provisioning a brand new one. Only "none" may offer a first launch, so a
  // failed lookup changes nothing here.
  const adoptLatest = useCallback(
    async (lookup: InstanceLookup) => {
      if (lookup.state === "failed") return;
      if (lookup.state === "none") {
        setContainerStatus("stopped");
        setLoadError(null);
        return;
      }
      setContainerStatus(lookup.instance.status === "running" ? "running" : "stopped");
      await hydrateInstance(lookup.instance.id);
    },
    [hydrateInstance],
  );

  const showLookup = useCallback(
    async (lookup: InstanceLookup) => {
      if (lookup.state === "failed") {
        setLoadError("Couldn't check on your Cloud OBS. That doesn't mean it's off. Try again?");
        return;
      }
      await adoptLatest(lookup);
    },
    [adoptLatest],
  );

  const retryLoad = useCallback(() => {
    setLoadError(null);
    void lookUpInstance().then(showLookup);
  }, [showLookup]);

  useEffect(() => {
    void lookUpInstance().then(showLookup);
  }, [showLookup]);

  const getWsUrl = useCallback(() => {
    if (!apiUrl || !instanceId) return Promise.reject(new Error("Instance not ready."));
    return mintWsUrl(apiUrl, {
      ticketPath: `/instances/${instanceId}/ws-ticket`,
      wsPath: `/instances/${instanceId}/obsws`,
      scope: "obsws",
      getToken: () => nodeToken(instanceId, "ws-ticket"),
    });
  }, [apiUrl, instanceId]);

  const obs = useObsWebSocket({
    getWsUrl: apiUrl && instanceId ? getWsUrl : null,
    password: obsWsPassword,
  });

  if (obs.status === "open" && justStarted) setJustStarted(false);

  // Live container lifecycle from the manager (start/stop/delete/crash), so the
  // page reflects state changes from other devices or admins without a refresh
  // -- and, critically, learns about a "started" the OBS socket can't carry
  // (there's no socket while the box is off).
  const handleLifecycle = useCallback(
    (payload: ObsInstanceLifecyclePayload) => {
      // Ignore events for an instance we're not tracking -- unless we're
      // tracking none yet, in which case a "started" adopts the new one below.
      if (instanceId && payload.instanceId !== instanceId) return;

      switch (payload.action) {
        case "starting":
          // Transitional: box is coming up elsewhere. The hook's `transition`
          // drives the "Starting…" UI; the terminal "started" hydrates/connects.
          break;
        case "stopping":
          // Transitional: a deliberate stop is underway. Stop the OBS socket from
          // fighting the imminent drop so we show "Stopping…", not "Reconnecting".
          obs.disconnect();
          break;
        case "stopped":
        case "error":
          setContainerStatus("stopped");
          setJustStarted(false);
          obs.disconnect();
          break;
        case "deleted":
          setInstanceId(null);
          setApiUrl(null);
          setObsWsPassword(null);
          setContainerStatus("stopped");
          setJustStarted(false);
          obs.disconnect();
          break;
        case "started":
          setContainerStatus("running");
          setJustStarted(true);
          if (payload.instanceId !== instanceId || !apiUrl || !obsWsPassword) {
            // New instance, or one we never fully loaded: fetch its node URL +
            // password; the OBS hook auto-connects once all three are set.
            void hydrateInstance(payload.instanceId);
          } else {
            obs.reconnect();
          }
          break;
      }
    },
    [instanceId, apiUrl, obsWsPassword, obs, hydrateInstance],
  );

  const findMissedEvent = async () => {
    const lookup = await lookUpInstance();
    // What the page shows by now, not when it asked.
    const shown = shownRef.current;
    if (shown.instanceId !== instanceId) return null;
    if (!instanceId) {
      await adoptLatest(lookup);
      return null;
    }
    return missedLifecycleEvent({ instanceId, running: shown.containerStatus === "running" }, lookup);
  };

  const { stopReason, clearStopReason, setStopReason, transition } = useObsLifecycleNotifications({
    instanceId,
    selfInitiatedRef,
    onEvent: handleLifecycle,
    findMissedEvent,
  });

  // Closure toast once OBS actually connects after a user-initiated start.
  useEffect(() => {
    if (obs.status === "open" && awaitingConnectRef.current) {
      awaitingConnectRef.current = false;
      toast.success("OBS connected", { description: "You're ready to go live." });
    }
  }, [obs.status]);

  return {
    instanceId,
    apiUrl,
    trackInstance,
    containerStatus,
    setContainerStatus,
    loadError,
    retryLoad,
    obs,
    awaitingConnectRef,
    selfInitiatedRef,
    justStarted,
    setJustStarted,
    loadingAddress: !obs.hasDialed && !loadError,
    stopReason,
    clearStopReason,
    setStopReason,
    transition,
  };
}

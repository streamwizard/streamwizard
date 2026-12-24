"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { useObsWebSocket } from "@repo/obs-web";
import { listOutputKeys } from "@/actions/irl/ingest-output-keys";
import { feedStatus, type IngestFeed, ingestFeedOf, isFeedSourceKind, putFeedBack } from "@/lib/obs/ingest-feed";
import type { IngestSourceAlertState, IngestSourceProblem } from "@/types/obs";

type Obs = ReturnType<typeof useObsWebSocket>;

type UseIngestSourceGuardOptions = {
  obs: Obs;
  /** The ingest node's host; a Media Source pulling from it is an ingest source. */
  obsPullHost: string;
  /** Off during the guided setup, which puts a missing source back by itself. */
  enabled: boolean;
};

// OBS has far fewer sources than this; the cap only keeps the map bounded.
const MAX_KNOWN_SOURCES = 200;

// Warns when an ingest source stops feeding OBS, and offers to undo it:
//  - removed: taken out of a scene → put the same source back in that scene
//  - broken: it no longer shows one of the user's feeds → put the last working
//    one back
// Ingest sources are Media Sources and the sources of our OBS plugin. They are
// recognised by the feed they show, not their name: people can name them and
// put them in any scene. Only sources seen working are watched, so one that
// never had a feed is left alone.
//
// Runs in every window that holds an OBS connection (the dashboard and the
// OBS viewer window), each showing its own warning. Putting the source back
// in one closes the other's, since it sees the source return.
export function useIngestSourceGuard({ obs, obsPullHost, enabled }: UseIngestSourceGuardOptions) {
  const {
    status,
    sceneItems,
    onSceneItemRemoved,
    getInputSettings,
    setInputSettings,
    addMediaSourceToScene,
    addStreamwizardSourceToScene,
    addExistingSourceToScene,
    sceneHasSource,
  } = obs;
  const active = enabled && status === "open";

  const [state, setStateValue] = useState<IngestSourceAlertState>("hidden");
  const [problem, setProblemValue] = useState<IngestSourceProblem | null>(null);
  const stateRef = useRef<IngestSourceAlertState>("hidden");
  // The problem being shown plus the working feed to restore.
  const problemRef = useRef<{ problem: IngestSourceProblem; feed: IngestFeed } | null>(null);
  // Read by the feed check, which finishes after awaits; keeps that effect
  // from re-running (and re-reading OBS) whenever the guard turns on or off.
  const activeRef = useRef(active);
  useEffect(() => {
    activeRef.current = active;
  }, [active]);
  // Ingest source name → the last of the user's feeds it showed. Kept after
  // a source disappears, so a removal (which only names the source) can
  // still be recognised and put back with the same feed.
  const knownIngestRef = useRef(new Map<string, IngestFeed>());
  const outputKeysRef = useRef<{ id: string; output_key: string }[] | null>(null);

  const setState = useCallback((next: IngestSourceAlertState) => {
    stateRef.current = next;
    setStateValue(next);
  }, []);

  const show = useCallback(
    (next: IngestSourceProblem, feed: IngestFeed) => {
      problemRef.current = { problem: next, feed };
      setProblemValue(next);
      setState("open");
    },
    [setState],
  );

  const close = useCallback(() => {
    problemRef.current = null;
    setProblemValue(null);
    setState("hidden");
  }, [setState]);

  // The user's output keys, the only ones that carry a feed. Loaded again when
  // a source names one we haven't seen (a key made since).
  const loadOutputKeys = useCallback(async (force: boolean) => {
    if (outputKeysRef.current && !force) return outputKeysRef.current;
    const { data } = await listOutputKeys();
    if (data) outputKeysRef.current = data;
    return outputKeysRef.current ?? [];
  }, []);

  // Re-read what every such source shows whenever the scene list changes (OBS
  // refreshes it on adds, removals, renames and settings changes).
  useEffect(() => {
    if (status !== "open") return;
    const sources = new Map<string, IngestFeed["inputKind"]>();
    for (const items of Object.values(sceneItems)) {
      for (const { sourceName, inputKind } of items) if (isFeedSourceKind(inputKind)) sources.set(sourceName, inputKind);
    }
    let cancelled = false;
    (async () => {
      const settings = await getInputSettings([...sources.keys()]);
      let keys = await loadOutputKeys(false);
      let reloaded = false;
      if (cancelled) return;
      const known = knownIngestRef.current;

      for (const [name, inputKind] of sources) {
        if (!settings[name]) continue;
        const feed = ingestFeedOf(inputKind, settings[name]);
        let feedIs = feedStatus(feed, obsPullHost, keys);
        if (feedIs === "unknown" && !reloaded) {
          keys = await loadOutputKeys(true);
          reloaded = true;
          if (cancelled) return;
          feedIs = feedStatus(feed, obsPullHost, keys);
        }

        if (feedIs === "mine") {
          known.delete(name);
          known.set(name, feed);
          const shown = problemRef.current;
          if (shown?.problem.kind === "broken" && shown.problem.sourceName === name && stateRef.current !== "restoring") {
            close();
          }
          continue;
        }

        const lastWorking = known.get(name);
        // Another kind of source under the same name isn't the one that worked.
        if (!lastWorking || lastWorking.inputKind !== inputKind || lastWorking.value === feed.value) continue;
        // Reported at once: OBS's properties dialog only saves a media source's
        // URL on OK, never per keystroke, and the plugin's feed is a pick from
        // a list.
        const shown = problemRef.current?.problem;
        const alreadyShown = shown?.kind === "broken" && shown.sourceName === name;
        if (activeRef.current && !alreadyShown) show({ kind: "broken", sourceName: name }, lastWorking);
      }
      while (known.size > MAX_KNOWN_SOURCES) known.delete(known.keys().next().value as string);
    })().catch(() => {
      // OBS busy or the socket dropped; the next scene refresh tries again.
    });
    return () => {
      cancelled = true;
    };
  }, [status, sceneItems, getInputSettings, loadOutputKeys, obsPullHost, close, show]);

  const putBack = useCallback(async () => {
    const shown = problemRef.current;
    if (!shown || stateRef.current === "restoring") return;
    setState("restoring");
    try {
      await putFeedBack(
        { setInputSettings, addMediaSourceToScene, addStreamwizardSourceToScene, addExistingSourceToScene },
        shown.problem,
        shown.feed,
      );
      close();
      toast.success("Your feed is back in OBS.");
    } catch {
      // Shown in the dialog; OBS refusing or the socket dropping is
      // something the user fixes, not something we report.
      setState("failed");
    }
  }, [setInputSettings, addMediaSourceToScene, addStreamwizardSourceToScene, addExistingSourceToScene, setState, close]);

  const leave = useCallback(() => {
    // Leaving a broken link alone means it's not ours to watch any more.
    const shown = problemRef.current;
    if (shown?.problem.kind === "broken") knownIngestRef.current.delete(shown.problem.sourceName);
    close();
  }, [close]);

  useEffect(() => {
    if (!active) return;
    return onSceneItemRemoved(({ sceneName, sourceName }) => {
      const feed = knownIngestRef.current.get(sourceName);
      if (feed) show({ kind: "removed", sceneName, sourceName }, feed);
    });
  }, [active, onSceneItemRemoved, show]);

  // Close a "removed" warning when the source comes back some other way
  // (Ctrl+Z in OBS, added by hand), and any warning once OBS is gone.
  const removed = problem?.kind === "removed" ? problem : null;
  const removedKey = removed ? `${removed.sceneName}\n${removed.sourceName}` : null;
  const hasSource = removed ? sceneHasSource(removed.sceneName, removed.sourceName) : false;
  const seenRef = useRef<{ key: string | null; has: boolean }>({ key: null, has: false });
  useEffect(() => {
    // A new removal starts as "was there": the scene list refreshes a moment
    // after the event, so it still shows the source at first.
    const had = seenRef.current.key === removedKey ? seenRef.current.has : true;
    seenRef.current = { key: removedKey, has: hasSource };
    if (stateRef.current === "hidden" || stateRef.current === "restoring") return;
    if (hasSource && !had) close();
    else if (!active) close();
  }, [removedKey, hasSource, active, close]);

  return { state, problem, putBack, leave };
}

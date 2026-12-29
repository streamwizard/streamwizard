"use client";

import { AutoSwitcherForm, type Scene, type SceneItem } from "@repo/obs-web";
import { clearSceneOverride, setSceneOverride, upsertAutoSwitcherConfig } from "@/actions/irl/auto-switcher";
import type { AutoSwitcherConfigRow } from "@repo/supabase/queries/irl/auto-switcher";
import type { IngestStreamKey } from "@repo/supabase/queries/ingest/ingest";
import { requestOrFail } from "@/lib/actions/guard-request";
import { useAutoSwitcherStatus } from "@/hooks/obs/use-auto-switcher-status";

/** The form shows an action's error in place, so a lost request becomes one. */
const failed = (error: string) => ({ ok: false as const, error });
const LOST_HOLD = "We didn't get an answer. Check which scene is held, then try again.";
const LOST_RELEASE = "We didn't get an answer, so your scene may still be held. Check your connection, then try again.";
const LOST_SAVE = "We couldn't confirm the save. Your changes are still here. Save again.";

interface AutoSwitcherTabProps {
  initialConfig: AutoSwitcherConfigRow | null;
  scenes: Scene[];
  sceneItems: Record<string, SceneItem[]>;
  streamKeys: IngestStreamKey[];
  obsConnected: boolean;
  /** OBS's program scene name, for "on air" when the status names no scene. */
  currentScene: string | null;
  /** The saved row changed: kept by the page so a tab switch does not lose it. */
  onSaved: (row: AutoSwitcherConfigRow) => void;
  /** Switches the program scene over the page's OBS connection. */
  onSwitchScene: (sceneName: string) => Promise<void>;
}

// The form holds the status block, the hold controls and the save bar; after
// a save it takes the saved values as its baseline.
export function AutoSwitcherTab({
  initialConfig,
  scenes,
  sceneItems,
  streamKeys,
  obsConnected,
  currentScene,
  onSaved,
  onSwitchScene,
}: AutoSwitcherTabProps) {
  const { status, connected } = useAutoSwitcherStatus();
  return (
    <AutoSwitcherForm
      initialConfig={initialConfig}
      scenes={scenes}
      sceneItems={sceneItems}
      cameras={streamKeys}
      obsConnected={obsConnected}
      status={status}
      statusConnected={connected}
      // The rows come from this app's actions, so they are full config rows.
      onSaved={(row) => onSaved(row as AutoSwitcherConfigRow)}
      currentScene={obsConnected ? currentScene : null}
      onSwitchScene={onSwitchScene}
      onHold={(...hold) => requestOrFail(() => setSceneOverride(...hold), failed, LOST_HOLD)}
      onRelease={() => requestOrFail(clearSceneOverride, failed, LOST_RELEASE)}
      onSave={(values) => requestOrFail(() => upsertAutoSwitcherConfig(values), failed, LOST_SAVE)}
    />
  );
}

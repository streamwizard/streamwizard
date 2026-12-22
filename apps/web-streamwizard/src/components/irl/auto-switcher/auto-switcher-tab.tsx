"use client";

import { AutoSwitcherForm, type Scene, type SceneItem } from "@repo/obs-web";
import { clearSceneOverride, setSceneOverride, upsertAutoSwitcherConfig } from "@/actions/irl/auto-switcher";
import type { AutoSwitcherConfigRow } from "@repo/supabase/queries/irl/auto-switcher";
import { useAutoSwitcherStatus } from "@/hooks/obs/use-auto-switcher-status";

interface AutoSwitcherTabProps {
  initialConfig: AutoSwitcherConfigRow | null;
  scenes: Scene[];
  sceneItems: Record<string, SceneItem[]>;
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
      obsConnected={obsConnected}
      status={status}
      statusConnected={connected}
      // The rows come from this app's actions, so they are full config rows.
      onSaved={(row) => onSaved(row as AutoSwitcherConfigRow)}
      currentScene={obsConnected ? currentScene : null}
      onSwitchScene={onSwitchScene}
      onHold={setSceneOverride}
      onRelease={clearSceneOverride}
      onSave={upsertAutoSwitcherConfig}
    />
  );
}

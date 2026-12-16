"use client";

import { useState } from "react";
import {
  AutoSwitcherForm,
  AutoSwitcherOverrideControls,
  type Scene,
  type SceneItem,
} from "@repo/obs-web";
import { autoSwitcherLiveScenesSchema } from "@repo/schemas/auto-switcher/settings";
import { clearSceneOverride, setSceneOverride, upsertAutoSwitcherConfig } from "@/actions/irl/auto-switcher";
import type { AutoSwitcherFormValues } from "@repo/schemas/auto-switcher/form";
import type { AutoSwitcherConfigRow } from "@repo/supabase/queries/irl/auto-switcher";
import { AutoSwitcherStatusCard } from "./auto-switcher-status-card";
import { useAutoSwitcherStatus } from "@/hooks/obs/use-auto-switcher-status";

interface AutoSwitcherTabProps {
  initialConfig: AutoSwitcherConfigRow | null;
  scenes: Scene[];
  sceneItems: Record<string, SceneItem[]>;
  obsConnected: boolean;
  /** Switches the program scene over the page's OBS connection. */
  onSwitchScene: (sceneName: string) => Promise<void>;
}

export function AutoSwitcherTab({ initialConfig, scenes, sceneItems, obsConnected, onSwitchScene }: AutoSwitcherTabProps) {
  const { status } = useAutoSwitcherStatus();
  // The last saved row, so the status card and "Go back" follow a save without a reload.
  const [config, setConfig] = useState(initialConfig);
  const enabled = config?.enabled ?? false;
  // "Go back" needs OBS and the first live scene in its scene list.
  const live = autoSwitcherLiveScenesSchema.safeParse(config?.live_scenes);
  const first = live.success ? scenes.find((s) => s.sceneUuid === live.data[0]?.uuid) : undefined;
  const goBack = obsConnected && first ? { name: first.sceneName, go: () => onSwitchScene(first.sceneName) } : null;

  return (
    <div className="space-y-4">
      <AutoSwitcherStatusCard status={status} enabled={enabled} goBack={goBack} />
      <AutoSwitcherOverrideControls
        scenes={scenes}
        status={status}
        enabled={enabled}
        onHold={setSceneOverride}
        onRelease={clearSceneOverride}
      />
      <AutoSwitcherForm
        initialConfig={initialConfig}
        scenes={scenes}
        sceneItems={sceneItems}
        obsConnected={obsConnected}
        onSave={async (values: AutoSwitcherFormValues) => {
          const result = await upsertAutoSwitcherConfig(values);
          if (result.ok && result.data) setConfig(result.data);
          return result;
        }}
      />
    </div>
  );
}

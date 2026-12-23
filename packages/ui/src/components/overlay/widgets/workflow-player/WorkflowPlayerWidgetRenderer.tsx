"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useGoogleFont } from "../../hooks/use-google-font";
import { useOverlayWsUrl } from "../../hooks/use-overlay-ws-url";
import { subscribeToWsRoom } from "../../lib/ws-store";
import type { OverlayItem, OverlayScene } from "../../types/item";
import { alertEffectKeyframes } from "../alert/alert-animations";
import { WorkflowPlayerScreen, WorkflowPlayerSound } from "./WorkflowPlayerScreen";
import {
  EMPTY_PLAYER_QUEUE,
  advanceQueue,
  commandFromFrame,
  commandKey,
  enqueueCommand,
  isSoundCommand,
  normalizeWorkflowPlayerWidgetConfig,
  type PlayerQueue,
  type ScreenCommand,
  type SoundCommand,
} from "./workflow-player-config";

export interface WorkflowPlayerWidgetRendererProps {
  item: OverlayItem;
  /** Its subscriber token is the room the commands arrive on. */
  scene?: OverlayScene;
  /** Editor flag: shows where the player sits while nothing plays. */
  isEditor?: boolean;
}

const EMPTY_LINES: { screen: PlayerQueue<ScreenCommand>; sound: PlayerQueue<SoundCommand> } = {
  screen: EMPTY_PLAYER_QUEUE,
  sound: EMPTY_PLAYER_QUEUE,
};

export function WorkflowPlayerWidgetRenderer({ item, scene, isEditor = false }: WorkflowPlayerWidgetRendererProps) {
  const cfg = useMemo(() => normalizeWorkflowPlayerWidgetConfig(item.config), [item.config]);
  useGoogleFont(cfg.fontFamily);

  const [lines, setLines] = useState(EMPTY_LINES);
  const token = scene?.subscriber_token;
  const wsUrl = useOverlayWsUrl();

  useEffect(() => {
    if (!token || !wsUrl) return;
    return subscribeToWsRoom(token, wsUrl, (raw) => {
      const command = commandFromFrame(raw, item.id);
      if (!command) return;
      setLines((l) =>
        isSoundCommand(command) ? { ...l, sound: enqueueCommand(l.sound, command) } : { ...l, screen: enqueueCommand(l.screen, command) },
      );
    });
  }, [token, wsUrl, item.id]);

  const nextScreen = useCallback((done: ScreenCommand) => setLines((l) => ({ ...l, screen: advanceQueue(l.screen, done) })), []);
  const nextSound = useCallback((done: SoundCommand) => setLines((l) => ({ ...l, sound: advanceQueue(l.sound, done) })), []);

  const { current } = lines.screen;
  const playingSound = lines.sound.current;
  const sound = playingSound && <WorkflowPlayerSound key={commandKey(playingSound)} command={playingSound} onGone={nextSound} />;

  if (current) {
    return (
      <>
        <style>{alertEffectKeyframes([cfg.animationIn, cfg.animationOut])}</style>
        <WorkflowPlayerScreen key={commandKey(current)} command={current} cfg={cfg} item={item} onGone={nextScreen} />
        {sound}
      </>
    );
  }
  if (!isEditor) return sound;
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        border: "2px dashed rgba(255,255,255,0.35)",
        borderRadius: 8,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 4,
        padding: 12,
        color: "rgba(255,255,255,0.75)",
        fontFamily: "Inter, sans-serif",
        textAlign: "center",
      }}
    >
      {sound}
      <strong style={{ fontSize: 16 }}>Workflow player</strong>
      <span style={{ fontSize: 13 }}>Clips, videos, sounds and messages from your workflows play here. Use Try it on a workflow to see one.</span>
    </div>
  );
}

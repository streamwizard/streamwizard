"use client";

import { useEffect, useMemo, useState, type CSSProperties } from "react";
import type { WorkflowOverlayCommand } from "@repo/schemas/workflow-overlay";
import { useGoogleFont } from "../../hooks/use-google-font";
import { useOverlayWsUrl } from "../../hooks/use-overlay-ws-url";
import { subscribeToWsRoom } from "../../lib/ws-store";
import type { OverlayItem, OverlayScene } from "../../types/item";
import {
  EMPTY_PLAYER_QUEUE,
  advanceQueue,
  clipEmbedUrl,
  commandFromFrame,
  enqueueCommand,
  normalizeWorkflowPlayerWidgetConfig,
  type PlayerQueue,
  type WorkflowPlayerWidgetItemConfig,
} from "./workflow-player-config";

export interface WorkflowPlayerWidgetRendererProps {
  item: OverlayItem;
  /** Its subscriber token is the room the commands arrive on. */
  scene?: OverlayScene;
  /** Editor flag: shows where the player sits while nothing plays. */
  isEditor?: boolean;
}

const SHADOW = "0 1px 2px rgba(0,0,0,0.85), 0 0 6px rgba(0,0,0,0.45)";

function Caption({ text, cfg }: { text: string; cfg: WorkflowPlayerWidgetItemConfig }) {
  if (text.trim() === "") return null;
  const style: CSSProperties = {
    fontFamily: `"${cfg.fontFamily}", sans-serif`,
    fontSize: cfg.fontSize,
    fontWeight: 700,
    color: cfg.color,
    textShadow: cfg.textShadow ? SHADOW : "none",
    lineHeight: 1.2,
    textAlign: "center",
    overflowWrap: "anywhere",
    padding: "4px 8px",
  };
  return <div style={style}>{text}</div>;
}

function Playing({ command, cfg }: { command: WorkflowOverlayCommand; cfg: WorkflowPlayerWidgetItemConfig }) {
  const top = cfg.captionPosition === "top";
  if (command.command === "play_clip") {
    const parent = typeof window === "undefined" ? "localhost" : window.location.hostname;
    return (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: top ? "column" : "column-reverse" }}>
        <Caption text={command.caption} cfg={cfg} />
        <iframe
          key={`${command.runId}:${command.seq}`}
          title={command.clip.title || "Clip"}
          src={clipEmbedUrl(command.clip.id, parent, cfg.muteClips)}
          allow="autoplay; encrypted-media"
          style={{ flex: 1, minHeight: 0, width: "100%", border: 0, background: "transparent" }}
        />
      </div>
    );
  }
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: top ? "column" : "column-reverse",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
      }}
    >
      <Caption text={command.text} cfg={cfg} />
      {command.imageUrl && (
        <img src={command.imageUrl} alt="" draggable={false} style={{ flex: 1, minHeight: 0, maxWidth: "100%", objectFit: "contain" }} />
      )}
    </div>
  );
}

export function WorkflowPlayerWidgetRenderer({ item, scene, isEditor = false }: WorkflowPlayerWidgetRendererProps) {
  const cfg = useMemo(() => normalizeWorkflowPlayerWidgetConfig(item.config), [item.config]);
  useGoogleFont(cfg.fontFamily);

  const [queue, setQueue] = useState<PlayerQueue>(EMPTY_PLAYER_QUEUE);
  const token = scene?.subscriber_token;
  const wsUrl = useOverlayWsUrl();

  useEffect(() => {
    if (!token || !wsUrl) return;
    return subscribeToWsRoom(token, wsUrl, (raw) => {
      const command = commandFromFrame(raw, item.id);
      if (command) setQueue((q) => enqueueCommand(q, command));
    });
  }, [token, wsUrl, item.id]);

  const current = queue.current;
  useEffect(() => {
    if (!current) return;
    const id = setTimeout(() => setQueue(advanceQueue), current.maxDurationMs);
    return () => clearTimeout(id);
  }, [current]);

  if (current) {
    return (
      <div style={{ width: "100%", height: "100%", overflow: "hidden" }}>
        <Playing command={current} cfg={cfg} />
      </div>
    );
  }
  if (!isEditor) return null;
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
      <strong style={{ fontSize: 16 }}>Workflow player</strong>
      <span style={{ fontSize: 13 }}>Clips and messages from your workflows play here. Use Try it on a workflow to see one.</span>
    </div>
  );
}

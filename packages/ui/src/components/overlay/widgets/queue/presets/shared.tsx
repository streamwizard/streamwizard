"use client";

import type { CSSProperties, ReactNode } from "react";
import { FitBox, hexToRgba, textStyle } from "../../goal/presets/shared";
import type { QueueGroup, QueueView } from "../queue-view";
import type { QueueWidgetItemConfig } from "../queue-widget-config";

export { GOAL_KEYFRAMES, capRadius, textStyle } from "../../goal/presets/shared";

/** What every queue preset gets. */
export interface QueuePresetProps {
  view: QueueView;
  cfg: QueueWidgetItemConfig;
}

export const oneLine: CSSProperties = { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };

export function plateStyle(cfg: QueueWidgetItemConfig): CSSProperties {
  return {
    background: hexToRgba(cfg.backgroundColor, cfg.backgroundOpacity),
    borderRadius: cfg.radius,
    padding: `${Math.round(cfg.fontSize * 0.7)}px ${Math.round(cfg.fontSize * 0.8)}px`,
    boxSizing: "border-box",
  };
}

export function labelStyle(cfg: QueueWidgetItemConfig): CSSProperties {
  return { ...oneLine, color: cfg.accentColor, fontSize: Math.round(cfg.fontSize * 0.75), fontWeight: 700 };
}

/** One group: its word, then a line for each person. Who is next is numbered. */
export function GroupList({ group, cfg }: { group: QueueGroup; cfg: QueueWidgetItemConfig }) {
  const fadeIn = cfg.animationIn === "none" ? undefined : "sw-goal-in-fade 450ms ease-out both";
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: Math.round(cfg.fontSize * 0.25), minWidth: 0 }}>
      {group.label && <div style={labelStyle(cfg)}>{group.label}</div>}
      {group.names.map((name, index) => (
        // By name too: somebody who moves up is drawn again and fades in.
        <div key={`${index}-${name}`} className="sw-goal-motion" style={{ display: "flex", gap: Math.round(cfg.fontSize * 0.45), minWidth: 0, animation: fadeIn }}>
          {group.id === "next" && <span style={{ flexShrink: 0, minWidth: "1.1em", opacity: 0.65 }}>{index + 1}</span>}
          <span style={oneLine}>{name}</span>
        </div>
      ))}
      {group.more && <div style={{ opacity: 0.75 }}>{group.more}</div>}
    </div>
  );
}

/** How to join on the left, how many wait on the right. */
function QueueFooter({ view, cfg }: QueuePresetProps) {
  if (!view.joinText && !view.waitingText) return null;
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: cfg.fontSize, fontSize: Math.round(cfg.fontSize * 0.8), minWidth: 0 }}>
      {view.joinText && <span style={oneLine}>{view.joinText}</span>}
      {view.waitingText && <span style={{ flexShrink: 0, opacity: 0.8 }}>{view.waitingText}</span>}
    </div>
  );
}

/** The card of the list and side by side looks: the groups, with the footer under them. */
export function QueueCard({ view, cfg, children }: QueuePresetProps & { children: ReactNode }) {
  return (
    <FitBox origin="top left" style={{ width: "100%" }}>
      <div style={{ ...textStyle(cfg), ...plateStyle(cfg), display: "flex", flexDirection: "column", gap: Math.round(cfg.fontSize * 0.8) }}>
        {children}
        <QueueFooter view={view} cfg={cfg} />
      </div>
    </FitBox>
  );
}

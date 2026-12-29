"use client";

import { capRadius, labelStyle, oneLine, plateStyle, textStyle, type QueuePresetProps } from "./shared";

/** Everything on one line, for the top or bottom of the screen. Long lists of names are cut off. */
export function QueueStrip({ view, cfg }: QueuePresetProps) {
  const gap = Math.round(cfg.fontSize * 0.5);
  return (
    <div
      style={{
        ...textStyle(cfg),
        ...plateStyle(cfg),
        width: "100%",
        height: "100%",
        paddingBlock: 0,
        borderRadius: capRadius(cfg.radius, cfg.fontSize * 3),
        display: "flex",
        alignItems: "center",
        gap: cfg.fontSize,
        overflow: "hidden",
        whiteSpace: "nowrap",
      }}
    >
      {view.groups.map((group) => (
        <div key={group.id} style={{ display: "flex", alignItems: "baseline", gap, minWidth: 0 }}>
          {group.label && <span style={{ ...labelStyle(cfg), flexShrink: 0 }}>{group.label}</span>}
          <span style={oneLine}>{[...group.names, group.more].filter(Boolean).join(", ")}</span>
        </div>
      ))}
      {view.joinText && <span style={{ flexShrink: 0, marginLeft: "auto" }}>{view.joinText}</span>}
      {view.waitingText && <span style={{ flexShrink: 0, marginLeft: view.joinText ? 0 : "auto", opacity: 0.8 }}>{view.waitingText}</span>}
    </div>
  );
}

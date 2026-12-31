"use client";

import type { CSSProperties } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ClipsWidgetConfig, DisplayFieldKey } from "../../types/clips";
import { formatClipField } from "../../lib/format-clip-fields";
import { reportOverlayActivity } from "../../lib/overlay-activity";
import { CLIP_SLOT_COUNT, ClipRotation, type ClipRotationView, type NextClipResult } from "./clip-rotation";
import { describeMediaError } from "./media-error";

export interface ClipsWidgetRendererProps<TCursor> {
  /**
   * Fetches the next clip to play, already carrying a playable URL. Called once
   * per transition; the renderer keeps one clip buffered ahead so this never
   * blocks what is on screen. Must be stable: a new one starts the rotation over.
   */
  fetchNextClip: (cursor: TCursor | null, excludeClipIds: string[]) => Promise<NextClipResult<TCursor>>;
  /** Composite config including display field visibility, layout, and playback settings. */
  config: ClipsWidgetConfig;
  /** What only the overlay editor's preview needs. */
  editor?: {
    paused: boolean;
    /** Each new value tries to play again, after the browser blocked it. */
    resumeTick: number;
    onAutoplayBlocked: () => void;
  };
}

const DEFAULT_FIELD_LAYOUT = { x: 0, y: 88, w: 100, h: 12, fontSize: 16 };

const EMPTY_STATE_STYLE: CSSProperties = {
  width: "100%",
  height: "100%",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  background: "rgba(0,0,0,0.85)",
  color: "#888",
  fontFamily: "system-ui, sans-serif",
  fontSize: 14,
};

/**
 * Three `<video>` elements in a ring: one visible, one fully buffered behind it,
 * one being fetched (see ClipRotation). While there is no clip to play the
 * widget is transparent, so a failed load never covers the stream.
 */
export function ClipsWidgetRenderer<TCursor>({ fetchNextClip, config, editor }: ClipsWidgetRendererProps<TCursor>) {
  const clipCrossfadeMs = useMemo(() => {
    if (config.clipTransition !== "crossfade") return 0;
    return Math.min(3000, Math.max(200, config.clipTransitionMs));
  }, [config.clipTransition, config.clipTransitionMs]);

  const videoOpacityTransitionStyle = useMemo(
    () =>
      ({
        transitionProperty: "opacity",
        transitionDuration: clipCrossfadeMs > 0 ? `${clipCrossfadeMs}ms` : "0ms",
        transitionTimingFunction: "ease-in-out",
      }) satisfies CSSProperties,
    [clipCrossfadeMs]
  );

  const [view, setView] = useState<ClipRotationView>({ status: "waiting", activeSlot: 0, clip: null });
  const { activeSlot, clip: currentClip } = view;
  const playing = view.status === "playing";

  const videoRefs = useRef<(HTMLVideoElement | null)[]>(
    Array.from({ length: CLIP_SLOT_COUNT }, () => null)
  );
  const rotationRef = useRef<ClipRotation<TCursor> | null>(null);
  // Read by the rotation, which must not start over on every config edit.
  const settingsRef = useRef({ random: false, crossfadeMs: 0 });
  const editorRef = useRef(editor);
  editorRef.current = editor;
  settingsRef.current = { random: config.sort === "random", crossfadeMs: clipCrossfadeMs };

  useEffect(() => {
    const rotation = new ClipRotation<TCursor>({
      fetchNextClip,
      player: (slot) => videoRefs.current[slot] ?? null,
      onView: (next) => {
        setView(next);
        if (next.status === "playing") reportOverlayActivity("clip_played");
      },
      settings: () => settingsRef.current,
      onAutoplayBlocked: () => editorRef.current?.onAutoplayBlocked(),
    });
    rotation.setPaused(editorRef.current?.paused ?? false);
    rotationRef.current = rotation;
    return rotation.start();
  }, [fetchNextClip]);

  const paused = editor?.paused;
  useEffect(() => {
    if (paused !== undefined) rotationRef.current?.setPaused(paused);
  }, [paused, editor?.resumeTick]);

  useEffect(() => {
    for (const el of videoRefs.current) {
      if (!el) continue;
      el.muted = config.clipMuted;
      el.volume = config.clipVolume;
    }
  }, [config.clipMuted, config.clipVolume]);

  // The players stay mounted in every state: the first clip loads into one
  // before there is anything to show.
  return (
    <div
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        overflow: "hidden",
        background: playing ? "#000" : "transparent",
      }}
    >
      {Array.from({ length: CLIP_SLOT_COUNT }, (_, slotIndex) => (
        <video
          key={slotIndex}
          ref={(el) => {
            videoRefs.current[slotIndex] = el;
          }}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            objectFit: "contain",
            opacity: playing && activeSlot === slotIndex ? 1 : 0,
            zIndex: activeSlot === slotIndex ? 1 : 0,
            ...videoOpacityTransitionStyle,
          }}
          muted={config.clipMuted}
          playsInline
          onEnded={() => rotationRef.current?.finished(slotIndex)}
          onError={() => {
            // The element never sees the HTTP status behind the failure — a
            // proxy 502/503 arrives here as a bare MEDIA_ERR_SRC_NOT_SUPPORTED.
            // Log the src so it can be replayed with curl.
            console.error(
              `[clips] slot ${slotIndex}: video error`,
              describeMediaError(videoRefs.current[slotIndex])
            );
            rotationRef.current?.finished(slotIndex);
          }}
        />
      ))}

      {view.status === "empty" ? (
        <div style={{ ...EMPTY_STATE_STYLE, position: "absolute", inset: 0, zIndex: 4 }}>
          No clips match this widget.
        </div>
      ) : null}

      {currentClip ? (
        // Above both players (0 and 1), below the "No clips match" message and the editor's own layers (10).
        <div style={{ position: "absolute", inset: 0, zIndex: 2, pointerEvents: "none" }}>
          {config.displayFieldOrder.map((key: DisplayFieldKey) => {
            if (!config.displayFields[key]) return null;
            const layout = config.displayFieldLayouts[key] ?? DEFAULT_FIELD_LAYOUT;
            return (
              <div
                key={key}
                style={{
                  position: "absolute",
                  left: `${layout.x}%`,
                  top: `${layout.y}%`,
                  width: `${layout.w}%`,
                  height: `${layout.h}%`,
                  fontSize: layout.fontSize,
                  color: "#fff",
                  fontFamily: "system-ui, sans-serif",
                  fontWeight: 600,
                  textShadow: "0 1px 4px rgba(0,0,0,0.85)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "flex-start",
                  overflow: "hidden",
                  boxSizing: "border-box",
                  padding: "2px 6px",
                }}
              >
                <span
                  style={{
                    whiteSpace: "nowrap",
                    textOverflow: "ellipsis",
                    overflow: "hidden",
                    width: "100%",
                  }}
                >
                  {formatClipField(
                    {
                      title: currentClip.title,
                      creatorName: currentClip.creatorName,
                      gameName: currentClip.gameName,
                      createdAtTwitch: currentClip.createdAtTwitch,
                      viewCount: currentClip.viewCount,
                      durationSec: currentClip.durationSec,
                    },
                    key
                  )}
                </span>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

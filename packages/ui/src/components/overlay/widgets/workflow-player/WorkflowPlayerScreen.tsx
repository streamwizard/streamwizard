"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useEditorAudioMuted } from "../../hooks/use-editor-audio";
import { getDesignSize } from "../../lib/item-scale";
import type { OverlayItem } from "../../types/item";
import { alertEffectStyle } from "../alert/alert-animations";
import { hexToRgba } from "../goal/presets/shared";
import { roundingRadiusPx } from "../media/media-widget-config";
import { clipEmbedUrl, type ScreenCommand, type SoundCommand, type WorkflowPlayerWidgetItemConfig } from "./workflow-player-config";

const SHADOW = "0 1px 2px rgba(0,0,0,0.85), 0 0 6px rgba(0,0,0,0.45)";
/** A video that hasn't started by now is given up on, so it can't hold the line. */
const VIDEO_LOAD_MS = 10_000;

type Config = WorkflowPlayerWidgetItemConfig;

function Caption({ text, cfg }: { text: string; cfg: Config }) {
  if (text.trim() === "") return null;
  const boxed = cfg.backgroundOpacity > 0;
  const lineHeight = cfg.fontSize * 1.2;
  const style: CSSProperties = {
    alignSelf: "center",
    maxWidth: "100%",
    boxSizing: "border-box",
    fontFamily: `"${cfg.fontFamily}", sans-serif`,
    fontSize: cfg.fontSize,
    fontWeight: cfg.fontWeight,
    color: cfg.color,
    textShadow: cfg.textShadow ? SHADOW : "none",
    lineHeight: 1.2,
    textAlign: "center",
    overflowWrap: "anywhere",
    padding: boxed ? "8px 16px" : "4px 8px",
    background: boxed ? hexToRgba(cfg.backgroundColor, cfg.backgroundOpacity) : undefined,
    // Measured on one line of text, so a caption of three lines isn't an oval.
    borderRadius: boxed ? roundingRadiusPx(cfg.backgroundRounding, { w: Infinity, h: lineHeight + 16 }) : undefined,
  };
  return <div style={style}>{text}</div>;
}

/**
 * A picture or video as large as fits, in its own shape, so rounded corners
 * land on the picture itself and not on the empty room around it.
 */
function FittedBox({ ratio, radius, children }: { ratio: number | null; radius: number; children: ReactNode }) {
  const roomRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    const room = roomRef.current;
    if (!room || !ratio) return;
    const fit = () => {
      const w = Math.min(room.clientWidth, room.clientHeight * ratio);
      setSize({ w, h: w / ratio });
    };
    fit();
    // The caption's font arrives late and changes how much room is left.
    const observer = new ResizeObserver(fit);
    observer.observe(room);
    return () => observer.disconnect();
  }, [ratio]);

  return (
    <div ref={roomRef} style={{ flex: 1, minHeight: 0, width: "100%", display: "flex", alignItems: "center", justifyContent: "center" }}>
      <div style={{ width: size?.w ?? 0, height: size?.h ?? 0, borderRadius: radius, overflow: "hidden", flexShrink: 0 }}>{children}</div>
    </div>
  );
}

function Picture({ url, radius }: { url: string; radius: number }) {
  const [ratio, setRatio] = useState<number | null>(null);
  return (
    <FittedBox ratio={ratio} radius={radius}>
      <img
        src={url}
        alt=""
        draggable={false}
        onLoad={(e) => setRatio(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight || 1)}
        style={{ display: "block", width: "100%", height: "100%" }}
      />
    </FittedBox>
  );
}

/** Plays once, `limitMs` at most from the moment it starts. */
function Video({ url, volume, limitMs, radius, onDone }: { url: string; volume: number; limitMs: number; radius: number; onDone(): void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [ratio, setRatio] = useState<number | null>(null);
  const [started, setStarted] = useState(false);
  const muted = useEditorAudioMuted() || volume === 0;

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    video.volume = volume;
    video.muted = muted;
  }, [volume, muted]);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    // OBS lets a browser source start with sound; a normal tab may not. There
    // a silent video beats a frozen one.
    video.play().catch(() => {
      video.muted = true;
      void video.play().catch(() => {});
    });
  }, [url]);

  useEffect(() => {
    const id = setTimeout(onDone, started ? limitMs : VIDEO_LOAD_MS);
    return () => clearTimeout(id);
  }, [started, limitMs, onDone]);

  return (
    <FittedBox ratio={ratio} radius={radius}>
      <video
        ref={ref}
        src={url}
        playsInline
        onLoadedMetadata={(e) => setRatio(e.currentTarget.videoWidth / e.currentTarget.videoHeight || 16 / 9)}
        onPlaying={() => setStarted(true)}
        onEnded={onDone}
        onError={onDone}
        style={{ display: "block", width: "100%", height: "100%" }}
      />
    </FittedBox>
  );
}

/** Runs `onDone` after `ms`. */
function useTimeUp(ms: number | null, onDone: () => void) {
  useEffect(() => {
    if (ms === null) return;
    const id = setTimeout(onDone, ms);
    return () => clearTimeout(id);
  }, [ms, onDone]);
}

function Media({ command, cfg, radius, onDone }: { command: ScreenCommand; cfg: Config; radius: number; onDone(): void }) {
  switch (command.command) {
    case "play_clip":
      return (
        <iframe
          title={command.clip.title || "Clip"}
          src={clipEmbedUrl(command.clip.id, typeof window === "undefined" ? "localhost" : window.location.hostname, cfg.muteClips)}
          allow="autoplay; encrypted-media"
          style={{ flex: 1, minHeight: 0, width: "100%", border: 0, borderRadius: radius, background: "transparent" }}
        />
      );
    case "play_video":
      return <Video url={command.videoUrl} volume={command.volume} limitMs={command.maxDurationMs} radius={radius} onDone={onDone} />;
    case "show_message":
      return command.imageUrl ? <Picture url={command.imageUrl} radius={radius} /> : null;
  }
}

/**
 * One command on screen: it comes on with the enter effect, stays for its own
 * time, and leaves with the exit effect before `onGone`. Keyed by the command,
 * so each one starts fresh.
 */
export function WorkflowPlayerScreen({ command, cfg, item, onGone }: { command: ScreenCommand; cfg: Config; item: OverlayItem; onGone(command: ScreenCommand): void }) {
  const [leaving, setLeaving] = useState(false);
  const [leave] = useState(() => () => setLeaving(true));
  const gone = useCallback(() => onGone(command), [command, onGone]);
  const exitMs = cfg.animationOut === "none" ? 0 : cfg.animationOutSeconds * 1000;

  // A video says itself when it's done.
  useTimeUp(leaving || command.command === "play_video" ? null : command.maxDurationMs, leave);
  useTimeUp(leaving ? exitMs : null, gone);

  const effect = leaving ? alertEffectStyle(cfg.animationOut, exitMs) : alertEffectStyle(cfg.animationIn, cfg.animationInSeconds * 1000);
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: cfg.captionPosition === "top" ? "column" : "column-reverse",
        justifyContent: "center",
        gap: 8,
        ...effect,
      }}
    >
      <Caption text={command.command === "show_message" ? command.text : command.caption} cfg={cfg} />
      <Media command={command} cfg={cfg} radius={roundingRadiusPx(cfg.mediaRounding, getDesignSize(item))} onDone={leave} />
    </div>
  );
}

/** One sound, heard next to whatever is on screen. */
export function WorkflowPlayerSound({ command, onGone }: { command: SoundCommand; onGone(command: SoundCommand): void }) {
  const gone = useCallback(() => onGone(command), [command, onGone]);
  const muted = useEditorAudioMuted();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const mutedRef = useRef(muted);

  useEffect(() => {
    mutedRef.current = muted;
    if (audioRef.current) audioRef.current.muted = muted;
  }, [muted]);

  useEffect(() => {
    const audio = new Audio(command.soundUrl);
    audio.volume = command.volume;
    audio.muted = mutedRef.current;
    audioRef.current = audio;
    audio.addEventListener("ended", gone);
    audio.addEventListener("error", gone);
    // Refused in a normal tab nobody clicked in yet: on to the next one.
    let stopped = false;
    audio.play().catch(() => {
      if (!stopped) gone();
    });
    return () => {
      stopped = true;
      audio.removeEventListener("ended", gone);
      audio.removeEventListener("error", gone);
      audio.pause();
      audioRef.current = null;
    };
  }, [command, gone]);

  useTimeUp(command.maxDurationMs, gone);
  return null;
}

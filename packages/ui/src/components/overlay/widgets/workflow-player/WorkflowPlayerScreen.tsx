"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useEditorAudioMuted } from "../../hooks/use-editor-audio";
import { getDesignSize } from "../../lib/item-scale";
import type { OverlayItem } from "../../types/item";
import { alertEffectStyle } from "../alert/alert-animations";
import { hexToRgba } from "../goal/presets/shared";
import { roundingRadiusPx } from "../media/media-widget-config";
import { clipEmbedUrl, clipFadeOutMs, type ScreenCommand, type SoundCommand, type WorkflowPlayerWidgetItemConfig } from "./workflow-player-config";

const SHADOW = "0 1px 2px rgba(0,0,0,0.85), 0 0 6px rgba(0,0,0,0.45)";
/** A video that hasn't started by now is given up on, so it can't hold the line. */
const VIDEO_LOAD_MS = 10_000;
/** Between two steps of a fading sound, and between two looks at how much of a clip is left. */
const FADE_STEP_MS = 25;

type Config = WorkflowPlayerWidgetItemConfig;
type ClipCommand = Extract<ScreenCommand, { command: "play_clip" }>;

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

/** The sound follows the picture: it comes on with the enter effect and is gone when the clip ends. */
type Fade = { inMs: number; outMs: number; leaving: boolean };

/** Takes the volume to `to` in `ms`. On a timer and not on frames, which stop while OBS doesn't show the overlay. */
function rampVolume(video: HTMLVideoElement, to: number, ms: number): () => void {
  const from = video.volume;
  if (ms <= 0 || from === to) {
    video.volume = to;
    return () => {};
  }
  const start = performance.now();
  const id = setInterval(() => {
    const part = Math.min(1, (performance.now() - start) / ms);
    video.volume = from + (to - from) * part;
    if (part === 1) clearInterval(id);
  }, FADE_STEP_MS);
  return () => clearInterval(id);
}

type VideoProps = {
  url: string;
  volume: number;
  limitMs: number;
  radius: number;
  /** Without it the sound is at `volume` from start to end. */
  fade?: Fade;
  onStarted?(): void;
  onDone(): void;
  /** It never started. Without this that counts as done. */
  onFailed?(): void;
};

/** Plays once, `limitMs` at most from the moment it starts. */
function Video({ url, volume, limitMs, radius, fade, onStarted, onDone, onFailed = onDone }: VideoProps) {
  const ref = useRef<HTMLVideoElement>(null);
  const [ratio, setRatio] = useState<number | null>(null);
  const [started, setStarted] = useState(false);
  const muted = useEditorAudioMuted() || volume === 0;
  const fades = fade !== undefined;
  const { inMs, outMs, leaving } = fade ?? { inMs: 0, outMs: 0, leaving: false };

  useEffect(() => {
    if (ref.current) ref.current.muted = muted;
  }, [muted]);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    if (fades && !started) return rampVolume(video, 0, 0);
    return leaving ? rampVolume(video, 0, clipFadeOutMs(outMs, video.duration * 1000)) : rampVolume(video, volume, inMs);
  }, [volume, fades, started, leaving, inMs, outMs]);

  // The clip starts to leave just before it ends, so the sound has time to fade.
  useEffect(() => {
    if (!fades || !started) return;
    const id = setInterval(() => {
      const video = ref.current;
      if (!video) return;
      const leftMs = (video.duration - video.currentTime) * 1000;
      if (leftMs <= clipFadeOutMs(outMs, video.duration * 1000)) onDone();
    }, FADE_STEP_MS);
    return () => clearInterval(id);
  }, [fades, started, outMs, onDone]);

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
    const id = started ? setTimeout(onDone, limitMs) : setTimeout(onFailed, VIDEO_LOAD_MS);
    return () => clearTimeout(id);
  }, [started, limitMs, onDone, onFailed]);

  return (
    <FittedBox ratio={ratio} radius={radius}>
      <video
        ref={ref}
        src={url}
        playsInline
        onLoadedMetadata={(e) => setRatio(e.currentTarget.videoWidth / e.currentTarget.videoHeight || 16 / 9)}
        onPlaying={() => {
          setStarted(true);
          onStarted?.();
        }}
        onEnded={onDone}
        onError={started ? onDone : onFailed}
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

/** Twitch's own clip player. It doesn't say when the clip is over, so its time decides. */
function ClipFrame({ command, muted, radius, onDone }: { command: ClipCommand; muted: boolean; radius: number; onDone(): void }) {
  useTimeUp(command.maxDurationMs, onDone);
  return (
    <iframe
      title={command.clip.title || "Clip"}
      src={clipEmbedUrl(command.clip.id, typeof window === "undefined" ? "localhost" : window.location.hostname, muted)}
      allow="autoplay; encrypted-media"
      style={{ flex: 1, minHeight: 0, width: "100%", border: 0, borderRadius: radius, background: "transparent" }}
    />
  );
}

type ClipProps = { command: ClipCommand; muted: boolean; radius: number; fade: Fade; onReady(): void; onDone(): void };

/**
 * Streams the clip's MP4, like the clips widget. Without one, or when it won't
 * start, Twitch's player takes over, whose sound we can't fade.
 */
function Clip({ command, muted, radius, fade, onReady, onDone }: ClipProps) {
  const [url, setUrl] = useState(command.clip.downloadUrl);
  const giveUp = useCallback(() => {
    setUrl(null);
    onReady();
  }, [onReady]);
  if (url === null) return <ClipFrame command={command} muted={muted} radius={radius} onDone={onDone} />;
  return (
    <Video
      url={url}
      volume={muted ? 0 : 1}
      limitMs={command.maxDurationMs}
      radius={radius}
      fade={fade}
      onStarted={onReady}
      onDone={onDone}
      onFailed={giveUp}
    />
  );
}

type MediaProps = { command: ScreenCommand; cfg: Config; radius: number; fade: Fade; onReady(): void; onDone(): void };

function Media({ command, cfg, radius, fade, onReady, onDone }: MediaProps) {
  switch (command.command) {
    case "play_clip":
      return <Clip command={command} muted={cfg.muteClips} radius={radius} fade={fade} onReady={onReady} onDone={onDone} />;
    case "play_video":
      return <Video url={command.videoUrl} volume={command.volume} limitMs={command.maxDurationMs} radius={radius} onDone={onDone} />;
    case "show_message":
      return command.imageUrl ? <Picture url={command.imageUrl} radius={radius} /> : null;
  }
}

/**
 * One command on screen: it comes on with the enter effect, stays for its own
 * time, and leaves with the exit effect before `onGone`. A clip comes on once
 * it plays, or the effect would be over before there is a picture. Keyed by
 * the command, so each one starts fresh.
 */
export function WorkflowPlayerScreen({ command, cfg, item, onGone }: { command: ScreenCommand; cfg: Config; item: OverlayItem; onGone(command: ScreenCommand): void }) {
  const [leaving, setLeaving] = useState(false);
  const [leave] = useState(() => () => setLeaving(true));
  const gone = useCallback(() => onGone(command), [command, onGone]);
  const [ready, setReady] = useState(command.command !== "play_clip" || command.clip.downloadUrl === null);
  const [show] = useState(() => () => setReady(true));
  const enterMs = cfg.animationIn === "none" ? 0 : cfg.animationInSeconds * 1000;
  const exitMs = cfg.animationOut === "none" ? 0 : cfg.animationOutSeconds * 1000;

  // A clip or a video says itself when it's done.
  useTimeUp(leaving || command.command !== "show_message" ? null : command.maxDurationMs, leave);
  useTimeUp(leaving ? exitMs : null, gone);

  const enter = ready ? alertEffectStyle(cfg.animationIn, enterMs) : { opacity: 0 };
  const effect = leaving ? alertEffectStyle(cfg.animationOut, exitMs) : enter;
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
      <Media
        command={command}
        cfg={cfg}
        radius={roundingRadiusPx(cfg.mediaRounding, getDesignSize(item))}
        fade={{ inMs: enterMs, outMs: exitMs, leaving }}
        onReady={show}
        onDone={leave}
      />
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

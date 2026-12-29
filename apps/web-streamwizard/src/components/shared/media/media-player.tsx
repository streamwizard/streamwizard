"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Maximize, Minimize, Music, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { IconButton, Slider, Spinner, cn } from "@repo/ui";
import { formatClipDuration } from "@/lib/format";

interface MediaPlayerProps {
  kind: "video" | "audio";
  url: string;
  className?: string;
}

/** iPhones only open the video itself full screen, with a call of their own. */
type IPhoneVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void };

/** How far an arrow key goes: a second or more in a long file, a tenth of a short one. */
export function seekStep(duration: number): number {
  return Math.min(5, duration / 10);
}

/** Plays a video or a sound, with the controls of the dashboard instead of the browser's own. Starts by itself. */
export function MediaPlayer({ kind, url, className }: MediaPlayerProps) {
  const frame = useRef<HTMLDivElement>(null);
  const media = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  // The browser tells the time four times a second, which stutters in a sound of two seconds.
  useEffect(() => {
    if (!playing) return;
    let next = requestAnimationFrame(function tick() {
      if (media.current) setTime(media.current.currentTime);
      next = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(next);
  }, [playing]);

  useEffect(() => {
    const changed = () => setFullscreen(document.fullscreenElement !== null && document.fullscreenElement === frame.current);
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);

  const toggle = () => {
    // A browser can refuse to play. The button then still says "Play".
    if (media.current?.paused) void media.current.play().catch(() => {});
    else media.current?.pause();
  };

  const seek = (seconds: number) => {
    if (!media.current) return;
    media.current.currentTime = Math.min(duration, Math.max(0, seconds));
    setTime(media.current.currentTime);
  };

  const seekByKey = (event: KeyboardEvent) => {
    const direction = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key];
    if (!direction) return;
    event.preventDefault();
    seek(time + direction * seekStep(duration));
  };

  const changeVolume = (next: number) => {
    if (!media.current) return;
    media.current.volume = next;
    media.current.muted = next === 0;
    // Not only once the browser tells: the next key press counts from here.
    setVolume(next);
    setMuted(next === 0);
  };

  const toggleMuted = () => {
    if (!media.current) return;
    // Unmuting a volume that was dragged to nothing should be heard.
    if (media.current.muted && media.current.volume === 0) media.current.volume = 1;
    media.current.muted = !media.current.muted;
  };

  const toggleFullscreen = () => {
    if (fullscreen) void document.exitFullscreen();
    else if (frame.current?.requestFullscreen) void frame.current.requestFullscreen().catch(() => {});
    else (media.current as IPhoneVideo | null)?.webkitEnterFullscreen?.();
  };

  const events = {
    src: url,
    autoPlay: true,
    onPlay: () => setPlaying(true),
    onPause: () => setPlaying(false),
    onWaiting: () => setWaiting(true),
    onPlaying: () => setWaiting(false),
    onTimeUpdate: () => setTime(media.current?.currentTime ?? 0),
    onDurationChange: () => setDuration(Number.isFinite(media.current?.duration) ? (media.current?.duration ?? 0) : 0),
    onVolumeChange: () => {
      setVolume(media.current?.volume ?? 1);
      setMuted(media.current?.muted ?? false);
    },
    onError: () => setFailed(true),
  };

  if (failed) {
    return (
      <p role="alert" className={cn("rounded-lg bg-muted px-4 py-10 text-center text-sm", className)}>
        Your browser can&apos;t play this file. Download it to check it.
      </p>
    );
  }

  const silent = muted || volume === 0;
  const position = `${formatClipDuration(time)} of ${formatClipDuration(duration)}`;
  return (
    <div ref={frame} className={cn("flex min-w-0 flex-col overflow-hidden rounded-lg border bg-card text-card-foreground", className)}>
      {kind === "video" ? (
        <video
          ref={media}
          {...events}
          playsInline
          onClick={toggle}
          className={cn("w-full cursor-pointer bg-muted object-contain", fullscreen ? "min-h-0 flex-1" : "max-h-[60vh]")}
        />
      ) : (
        <div className="flex items-center justify-center bg-muted py-12">
          <audio ref={media} {...events} />
          <Music aria-hidden className="size-10 text-muted-foreground" />
        </div>
      )}
      <div role="group" aria-label={kind === "video" ? "Video controls" : "Sound controls"} className="flex items-center gap-1 border-t p-1.5 max-sm:flex-wrap">
        <IconButton variant="ghost" label={playing ? "Pause" : "Play"} onClick={toggle}>
          {playing && waiting ? <Spinner aria-hidden /> : playing ? <Pause /> : <Play />}
        </IconButton>
        {/* On a phone it has a row of its own: next to the buttons there is no room to drag. */}
        <Slider
          aria-label="Position"
          aria-valuetext={position}
          className="mx-2 h-11 min-w-0 flex-1 cursor-pointer max-sm:order-first max-sm:basis-[calc(100%-1rem)] md:h-8"
          value={[time]}
          max={duration || 1}
          step={0.01}
          disabled={duration === 0}
          onKeyDown={seekByKey}
          onValueChange={([next = 0]) => seek(next)}
        />
        <span aria-hidden className="shrink-0 px-1 text-xs max-sm:mr-auto text-muted-foreground tabular-nums">
          {formatClipDuration(time)} / {formatClipDuration(duration)}
        </span>
        <IconButton variant="ghost" label={silent ? "Turn the sound on" : "Turn the sound off"} onClick={toggleMuted}>
          {silent ? <VolumeX /> : <Volume2 />}
        </IconButton>
        {/* Not on a phone: that has its own buttons for it, and an iPhone allows nothing else. */}
        <Slider
          aria-label="Volume"
          aria-valuetext={`${Math.round((silent ? 0 : volume) * 100)}%`}
          className="mr-2 h-8 w-20 shrink-0 cursor-pointer max-sm:hidden"
          value={[silent ? 0 : volume]}
          max={1}
          step={0.05}
          onValueChange={([next = 0]) => changeVolume(next)}
        />
        {kind === "video" && (
          <IconButton variant="ghost" label={fullscreen ? "Leave full screen" : "Full screen"} onClick={toggleFullscreen}>
            {fullscreen ? <Minimize /> : <Maximize />}
          </IconButton>
        )}
      </div>
    </div>
  );
}

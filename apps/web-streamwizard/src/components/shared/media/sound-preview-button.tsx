"use client";

import { useEffect, useRef, useState } from "react";
import { Play, Square } from "lucide-react";
import { Button, cn } from "@repo/ui";

/** Plays the chosen sound once, so a file name is never the only clue. */
export function SoundPreviewButton({
  url,
  volume = 1,
  variant = "outline",
  className,
}: {
  url: string;
  volume?: number;
  variant?: "outline" | "ghost";
  className?: string;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);

  const stop = () => {
    audioRef.current?.pause();
    audioRef.current = null;
    setPlaying(false);
  };

  // A different file, or the field going away, ends whatever was playing.
  useEffect(() => stop, [url]);

  const toggle = () => {
    if (playing) return stop();
    const audio = new Audio(url);
    audio.volume = Math.min(1, Math.max(0, volume));
    audio.onended = stop;
    audioRef.current = audio;
    setPlaying(true);
    audio.play().catch(stop);
  };

  return (
    <Button
      type="button"
      size="icon"
      variant={variant}
      className={cn("size-10 shrink-0", className)}
      aria-label={playing ? "Stop the preview" : "Play the sound"}
      onClick={toggle}
    >
      {playing ? <Square className="size-4" /> : <Play className="size-4" />}
    </Button>
  );
}

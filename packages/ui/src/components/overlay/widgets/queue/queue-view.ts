import type { OverlayQueue } from "@repo/schemas/viewer-queue";
import type { QueueWidgetItemConfig } from "./queue-widget-config";

/** More players than this end in "+3", so one big game never fills the screen. */
const PLAYING_SHOWN = 10;

export interface QueueGroup {
  id: "playing" | "next";
  /** "" when the streamer left the word out. */
  label: string;
  names: string[];
  /** "+3", or "" when everybody is in `names`. */
  more: string;
}

export interface QueueView {
  /** Who plays now, then who is next. Only the ones with somebody in them. */
  groups: QueueGroup[];
  /** "!join to play", while people can. */
  joinText: string;
  /** "5 waiting". */
  waitingText: string;
}

/** What to draw, or null when the widget is hidden: closed and empty, or all that is left to show is switched off. */
export function buildQueueView(queue: OverlayQueue | null, cfg: QueueWidgetItemConfig): QueueView | null {
  if (!queue || (!queue.open && queue.playing.length === 0 && queue.waiting === 0)) return null;
  const playing = queue.playing.slice(0, PLAYING_SHOWN);
  const missing = queue.playing.length - playing.length;
  const all: QueueGroup[] = [
    { id: "playing", label: cfg.playingLabel.trim(), names: cfg.showPlaying ? playing : [], more: missing > 0 ? `+${missing}` : "" },
    { id: "next", label: cfg.nextLabel.trim(), names: cfg.showNext ? queue.next.slice(0, cfg.nextCount) : [], more: "" },
  ];
  const groups = all.filter(({ names }) => names.length > 0);
  const joinText = cfg.showJoin && queue.open && queue.join ? `${queue.join} ${cfg.joinLabel}`.trim() : "";
  const waitingText = cfg.showWaiting && (queue.open || queue.waiting > 0) ? `${queue.waiting} ${cfg.waitingLabel}`.trim() : "";
  return groups.length > 0 || joinText || waitingText ? { groups, joinText, waitingText } : null;
}

/** What the editor draws while the real queue is hidden, so there is something to style. */
export const EXAMPLE_QUEUE: OverlayQueue = {
  open: true,
  playing: ["PixelPia", "NoScopeNina", "CouchKoen"],
  next: ["LootLars", "TurboTess", "MossyMax", "RetroRoos", "SnackSam", "GlitchGijs", "WaveWout", "BossBente", "CozyCas", "JumpyJip"],
  waiting: 12,
  join: "!join",
};

import type { supabase } from "@repo/supabase";
import type { TwitchApi } from "@repo/twitch-api";

/** A stream that is live, and whose it is. */
export interface LiveStream {
  readonly broadcasterId: string;
  /** The StreamWizard user whose channel it is. */
  readonly userId: string;
  readonly streamId: string;
  /**
   * Twitch archive video for this stream. null = known missing, keep looking;
   * undefined = not read from the database yet (resume after a restart).
   */
  videoId?: string | null;
}

/** What is known about a stream while it is live. One per stream: the next one on the channel starts a new record. */
export interface LiveStreamRecord extends LiveStream {
  /** How often the archive video was looked up at Twitch. */
  videoLookups: number;
  /** End of the last successful clip pull; null until the first one lands. */
  lastClipPullAt: Date | null;
}

/** One round of work for a live stream, handed to every step of it. */
export interface LiveRound {
  readonly stream: LiveStreamRecord;
  readonly twitchApi: TwitchApi;
  /** When Twitch says that the stream started. */
  readonly streamStartedAt: Date;
  readonly now: Date;
  /**
   * The database, as long as this is still the stream on the channel. Throws
   * `StreamOver` when it ended or a new one started, so a step that was
   * waiting for Twitch can't write for the old stream. Take it at every call
   * (`upsertClips(round.db, rows)`), not once at the top.
   */
  readonly db: typeof supabase;
}

/** The stream of this round is no longer the one on the channel: the round stops, and there is nothing to report. */
export class StreamOver extends Error {}

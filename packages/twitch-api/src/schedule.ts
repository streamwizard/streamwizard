import { TwitchApiBaseClient } from "./base-client";

/** One stream on the channel's Twitch schedule. */
export interface ScheduleSegment {
  id: string;
  start_time: string;
  end_time: string;
  title: string;
  /** Set when the stream was canceled. */
  canceled_until: string | null;
  is_recurring: boolean;
}

/** Create Channel Stream Schedule Segment fields. */
export interface NewScheduleSegment {
  /** RFC 3339. */
  start_time: string;
  /** IANA time zone, e.g. Europe/Amsterdam. */
  timezone: string;
  /** Minutes, 30 to 1380. */
  duration: number;
  is_recurring: boolean;
  category_id?: string;
  /** 140 characters. */
  title?: string;
}

/** The channel's Twitch schedule. Every write needs channel:manage:schedule. */
export class TwitchScheduleClient extends TwitchApiBaseClient {
  constructor(broadcaster_id: string | null = null) {
    super(broadcaster_id);
  }

  /** Adds a stream to the schedule. Non-recurring ones need Affiliate or Partner. */
  async createSegment(segment: NewScheduleSegment): Promise<ScheduleSegment> {
    // Twitch documents duration as a string of minutes.
    const body = { ...segment, duration: String(segment.duration) };
    const response = await this.clientApi().post("/schedule/segment", body, { params: { broadcaster_id: this.broadcaster_id } });
    const created = response.data?.data?.segments?.[0];
    if (!created) throw new Error("Twitch returned no schedule segment");
    return created;
  }

  /** The next streams on the schedule, from now on. Empty when there is no schedule (Twitch answers 404). */
  async getUpcomingSegments(first = 5): Promise<ScheduleSegment[]> {
    try {
      const response = await this.clientApi().get("/schedule", { params: { broadcaster_id: this.broadcaster_id, first } });
      return response.data?.data?.segments ?? [];
    } catch (error) {
      if ((error as { response?: { status?: number } }).response?.status === 404) return [];
      throw error;
    }
  }

  /** Cancels one scheduled stream. For a recurring one Twitch cancels its next time. */
  async cancelSegment(segmentId: string): Promise<void> {
    await this.clientApi().patch("/schedule/segment", { is_canceled: true }, { params: { broadcaster_id: this.broadcaster_id, id: segmentId } });
  }

  /** Turns vacation mode on (from `start` to `end`, RFC 3339) or off. */
  async setVacation(vacation: { start: string; end: string } | null): Promise<void> {
    await this.clientApi().patch("/schedule/settings", null, {
      params: {
        broadcaster_id: this.broadcaster_id,
        is_vacation_enabled: vacation !== null,
        ...(vacation ? { vacation_start_time: vacation.start, vacation_end_time: vacation.end, timezone: "UTC" } : {}),
      },
    });
  }
}

import type { AxiosInstance } from "axios";
import { TwitchApiBaseClient } from "./base-client";

/** One stream on the channel's Twitch schedule. */
export interface ScheduleSegment {
  id: string;
  start_time: string;
  /** Null when the streamer gave no duration. */
  end_time: string | null;
  title: string;
  /** Set when the stream was canceled. */
  canceled_until: string | null;
  category: { id: string; name: string } | null;
  is_recurring: boolean;
}

/** What is planned on a channel. */
export interface UpcomingSchedule {
  /** Soonest first, canceled ones and one that is on right now included. */
  segments: ScheduleSegment[];
  /** Vacation mode: streams that start in it don't happen. */
  vacation: { start_time: string; end_time: string } | null;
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

/** The most streams Twitch gives at once. */
const SCHEDULE_PAGE = 25;
const MAX_SCHEDULE_PAGES = 8;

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

  /**
   * The first stream on the schedule that `matches`, from `from` (RFC 3339) or
   * now on, or null. Weekly streams repeat without end, so it looks at the
   * next 200 at most. No schedule at all is null too.
   */
  async findSegment(matches: (segment: ScheduleSegment) => boolean, from?: string): Promise<ScheduleSegment | null> {
    for await (const { segments } of this.pages(this.clientApi(), from)) {
      const found = segments.find(matches);
      if (found) return found;
    }
    return null;
  }

  /**
   * Every stream planned from now until `until`, at most 200, and the vacation.
   * Public data, so with the app token. A channel without a schedule has no
   * segments; any other failure throws.
   */
  async getUpcoming(until: Date): Promise<UpcomingSchedule> {
    const upcoming: UpcomingSchedule = { segments: [], vacation: null };
    const inTime = (segment: ScheduleSegment) => Date.parse(segment.start_time) < until.getTime();
    for await (const { segments, vacation } of this.pages(this.appApi())) {
      upcoming.vacation = vacation;
      upcoming.segments.push(...segments.filter(inTime));
      if (!segments.every(inTime)) break;
    }
    return upcoming;
  }

  /** The schedule page by page. None at all when Twitch answers 404: there is no schedule, or nothing on it. */
  private async *pages(api: AxiosInstance, from?: string): AsyncGenerator<UpcomingSchedule> {
    let after: string | undefined;
    for (let page = 0; page < MAX_SCHEDULE_PAGES; page++) {
      let answer: { data?: { segments?: ScheduleSegment[] | null; vacation?: UpcomingSchedule["vacation"] }; pagination?: { cursor?: string } };
      try {
        const response = await api.get("/schedule", {
          params: { broadcaster_id: this.broadcaster_id, first: SCHEDULE_PAGE, ...(from ? { start_time: from } : {}), ...(after ? { after } : {}) },
        });
        answer = response.data;
      } catch (error) {
        if ((error as { response?: { status?: number } }).response?.status === 404) return;
        throw error;
      }
      if (!answer.data) throw new Error("Twitch returned no schedule");
      yield { segments: answer.data.segments ?? [], vacation: answer.data.vacation ?? null };
      after = answer.pagination?.cursor || undefined;
      if (!after) return;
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

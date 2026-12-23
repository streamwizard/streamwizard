import type { Database, Json } from "@repo/supabase";
import { supabase } from "@repo/supabase";
import { insertStreamEvent, selectLiveStream } from "@repo/supabase/queries/stream/events";
import type { EventSubSubscriptionType } from "@repo/types/eventsub";
import { pickStreamEventData } from "./event-data-allowlist";

type StreamEvent = {
  broadcaster_id: string;
  event_type: EventSubSubscriptionType;
  event_data: any;
  metadata: any;
};

class StreameventsLogger {
  private readonly tableName = "stream_events";
  protected async logEvent(event: Database["public"]["Tables"]["stream_events"]["Insert"]) {
    const { data, error } = await insertStreamEvent(supabase, event);
    if (error) {
      throw error;
    }
    return data;
  }

  // The live stream and how far into it we are, or null when the broadcaster
  // isn't live: stream_id/offset_seconds only exist during a stream, and
  // EventSub keeps delivering events (reward edits, channel.update, ads) while
  // offline. A failed read throws; it doesn't mean offline.
  protected async getLivePosition(broadcasterId: string): Promise<{ stream_id: string; offset_seconds: number } | null> {
    const { data, error } = await selectLiveStream(supabase, broadcasterId);
    if (error) throw error;
    if (!data?.stream_id || !data.stream_started_at) return null;

    const offsetMs = Date.now() - new Date(data.stream_started_at).getTime();
    return { stream_id: data.stream_id, offset_seconds: Math.floor(offsetMs / 1000) };
  }

  // log a twitch event. Only the allow-listed fields of the payload are
  // stored (see event-data-allowlist.ts). Returns null (no insert, no throw)
  // when the type isn't stored or the broadcaster is offline; a failed read or
  // insert throws, because the event is lost then.
  public async logTwitchEvent(event: StreamEvent) {
    const eventData = pickStreamEventData(event.event_type, event.event_data);
    if (!eventData) return null;

    const position = await this.getLivePosition(event.broadcaster_id);
    if (!position) return null;

    return await this.logEvent({
      broadcaster_id: event.broadcaster_id,
      event_type: event.event_type,
      // Picked fields of a JSON payload, so still JSON.
      event_data: eventData as Json,
      metadata: event.metadata,
      provider: "twitch",
      ...position,
    });
  }

  // log a StreamWizard-internal event (e.g. obs.scene_switch from the
  // auto-switcher). stream_id/offset_seconds only exist while the
  // broadcaster is live on Twitch, so this returns false (no insert, no
  // throw) when they're offline — callers keep their own log regardless.
  // Throws on a failed read or insert, like logTwitchEvent.
  public async logStreamwizardEvent(event: { broadcaster_id: string; event_type: string; event_data: any; metadata?: any }): Promise<boolean> {
    const position = await this.getLivePosition(event.broadcaster_id);
    if (!position) return false;

    await this.logEvent({
      broadcaster_id: event.broadcaster_id,
      event_type: event.event_type,
      event_data: event.event_data,
      metadata: event.metadata ?? {},
      provider: "streamwizard",
      ...position,
    });
    return true;
  }
}

export const streamEventsLogger = new StreameventsLogger();

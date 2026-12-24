import { DiscordErrorCode } from "../errors";
import { nullOn } from "../lib/request";
import { route } from "../lib/route";
import { DiscordGuildScopedClient } from "./client";

export const DiscordEventStatus = { Scheduled: 1, Active: 2, Completed: 3, Canceled: 4 } as const;

/** An event somewhere outside Discord, such as a Twitch channel. */
const EXTERNAL = 3;
/** Discord's only level: members of the server can see it. */
const GUILD_ONLY = 2;

export interface DiscordScheduledEvent {
  id: string;
  /** Who made it. The bot changes its own events with Create Events alone, others need Manage Events. */
  creator_id: string | null;
  name: string;
  description: string | null;
  /** ISO 8601, like the end. */
  scheduled_start_time: string;
  scheduled_end_time: string | null;
  /** A DiscordEventStatus. Discord starts and ends an external event by itself at its times. */
  status: number;
  /** Where it is; null for an event in a voice channel. */
  entity_metadata: { location?: string } | null;
}

export interface DiscordEventInput {
  /** 1 to 100 characters. */
  name: string;
  /** Up to 1000 characters. Null, or empty, for none. */
  description?: string | null;
  /** 1 to 100 characters. An address becomes a link. */
  location: string;
  /** ISO 8601, in the future. */
  scheduled_start_time: string;
  /** ISO 8601, after the start. Discord asks for one on every external event. */
  scheduled_end_time: string;
  /** Shown in the server's audit log. */
  reason?: string;
}

/** Only what is given changes. */
export interface DiscordEventChanges extends Partial<DiscordEventInput> {
  /** Scheduled to Active or Canceled, Active to Completed. Nothing comes back from the last two. */
  status?: number;
}

/** The scheduled events of a server that happen outside Discord. */
export class DiscordEventsClient extends DiscordGuildScopedClient {
  /** Every event that isn't over yet, those of others included. */
  async list(): Promise<DiscordScheduledEvent[]> {
    return this.request(route`/guilds/${this.config.guildId}/scheduled-events`);
  }

  /**
   * Makes an event. Needs Create Events. A server holds 100 events that aren't
   * over: the next one throws DiscordRefusedError with MaxScheduledEvents.
   */
  async create({ reason, location, description, ...event }: DiscordEventInput): Promise<DiscordScheduledEvent> {
    return this.request(route`/guilds/${this.config.guildId}/scheduled-events`, {
      method: "POST",
      body: {
        ...event,
        ...(description ? { description } : {}),
        entity_type: EXTERNAL,
        entity_metadata: { location },
        privacy_level: GUILD_ONLY,
      },
      reason,
    });
  }

  /** Changes an event. Throws DiscordUnknownEventError when somebody deleted it. */
  async edit(eventId: string, { reason, location, description, ...changes }: DiscordEventChanges): Promise<DiscordScheduledEvent> {
    return this.request(route`/guilds/${this.config.guildId}/scheduled-events/${eventId}`, {
      method: "PATCH",
      body: {
        ...changes,
        ...(description === undefined ? {} : { description: description || null }),
        ...(location === undefined ? {} : { entity_metadata: { location } }),
      },
      reason,
    });
  }

  /** Deletes an event. One that is already gone counts as done. */
  async delete(eventId: string, reason?: string): Promise<void> {
    await this.request<void>(route`/guilds/${this.config.guildId}/scheduled-events/${eventId}`, { method: "DELETE", reason }).catch(
      nullOn(DiscordErrorCode.UnknownScheduledEvent),
    );
  }
}

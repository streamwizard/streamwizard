"use client";

import { formatDuration } from "@/lib/format";
import { getEventTypeInfo } from "@/lib/stream-events/stream-events";
import type { TimelineEvent } from "./types";
import { useVideoPlayerStore } from "@/stores/video-dialog-store";
import { EventContextMenu } from "@/components/vods/event-context-menu";
import { useState } from "react";

interface EventMarkersProps {
  events: TimelineEvent[];
  secondsToPercent: (seconds: number) => number;
  disabled?: boolean;
}

/**
 * Renders event marker dots on the timeline
 */
export function EventMarkers({ events, secondsToPercent, disabled }: EventMarkersProps) {
  const { seekToEvent, events: storeEvents } = useVideoPlayerStore();

  const handleEventClick = (e: React.MouseEvent, event: TimelineEvent) => {
    e.stopPropagation();
    if (disabled ) return;

    // Seek to event position
    seekToEvent(event.id);
  };

  return (
    <>
      {events.map((event) => {
        const eventPercent = secondsToPercent(event.offset);
        if (eventPercent < 0 || eventPercent > 100) return null;
        const info = getEventTypeInfo(event.type);

        // Find the full StreamEvent from the store for the context menu
        const fullEvent = storeEvents.find((e) => e.id === event.id);

        const description = `${event.label} - ${formatDuration(event.offset)}`;
        const markerDot = (
          <button
            key={event.id}
            type="button"
            // The events panel lists the same events, so a keyboard doesn't have to pass every dot.
            tabIndex={-1}
            aria-label={description}
            className={`absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 cursor-pointer rounded-full ${info.color} ring-2 ring-white shadow-md hover:scale-150 transition-transform z-20`}
            style={{ left: `${eventPercent}%` }}
            onClick={(e) => handleEventClick(e, event)}
            title={description}
          />
        );

        if (!fullEvent) return markerDot;

        return (
          <EventContextMenu key={event.id} event={fullEvent}>
            {markerDot}
          </EventContextMenu>
        );
      })}
    </>
  );
}

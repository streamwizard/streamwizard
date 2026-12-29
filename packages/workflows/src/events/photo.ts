import type { NeutralEventOf } from "./types";

type Photo = { photoId: string; at: Date } & ({ key: string } | { problem: NonNullable<NeutralEventOf<"phone.photo">["data"]["problem"]> });

/** It starts no workflow, it only moves on the run that asked for it, so whose channel it is doesn't matter. */
export function photoEvent(photo: Photo): NeutralEventOf<"phone.photo"> {
  const taken = "key" in photo;
  return {
    type: "phone.photo",
    provider: "streamwizard",
    // A problem doesn't stand in the way of the photo itself: another phone of the streamer may be live.
    id: `photo-${photo.photoId}-${taken ? "taken" : photo.problem}`,
    broadcasterId: "streamwizard",
    occurredAt: photo.at.toISOString(),
    data: { photoId: photo.photoId, key: taken ? photo.key : null, problem: taken ? null : photo.problem },
  };
}

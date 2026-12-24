import type { ClipPostInput } from "@repo/discord-message/clips";
import type { RecapInput } from "@repo/discord-message/recap";

// Made-up posts for the previews. The real builders turn them into a message,
// so a preview shows what Discord gets.

/** The channel the posts are about. */
export interface PreviewChannel {
  name: string;
  url: string;
}

export const previewChannel = (login: string | null | undefined): PreviewChannel => ({
  name: login ?? "Wumpus",
  url: `https://www.twitch.tv/${(login ?? "wumpus").toLowerCase()}`,
});

export const exampleClip = ({ name }: PreviewChannel): Omit<ClipPostInput, "text"> => ({
  clipId: "BlushingFancyClipPogChamp",
  title: "He fell off again",
  creator: "Clyde",
  streamer: name,
});

export const exampleRecap = ({ name, url }: PreviewChannel): Omit<RecapInput, "text"> => ({
  streamer: name,
  url,
  title: "First playthrough, no spoilers",
  game: "Elden Ring",
  lengthSeconds: 3 * 3600 + 24 * 60,
  peakViewers: 128,
  newFollowers: 37,
  newSubs: 9,
  clips: [
    { id: "BlushingFancyClipPogChamp", title: "He fell off again", creator: "Clyde", views: 412 },
    { id: "SneakyGoldenClipKappa", title: "The door was open the whole time", creator: "Nelly", views: 187 },
    { id: "BraveTinyClipLUL", title: "Chat called it", creator: "Clyde", views: 64 },
  ],
});

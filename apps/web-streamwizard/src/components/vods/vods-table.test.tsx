import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { TwitchVideo } from "@/types/twitch-video";
import { VodsTable } from "./vods-table";

test("each VOD's title is a link to its page, for a keyboard", () => {
  const video = { id: "42", title: "Rainy bike ride", thumbnail_url: "", duration: "3h12m", view_count: 10, created_at: "2026-11-02T00:00:00Z", language: "en", type: "archive" } as TwitchVideo;
  const html = renderToStaticMarkup(
    <VodsTable videos={[video]} selectedIds={new Set()} onSelectionChange={() => {}} onVideoClick={() => {}} onRefresh={() => {}} />,
  );
  expect(html).toMatch(/<a [^>]*href="\/dashboard\/vods\/42"[^>]*>Rainy bike ride/);
});

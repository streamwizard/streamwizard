import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { RecentIngestSession } from "@repo/supabase/queries/ingest/user-sessions";
import { RecentStreams } from "./recent-streams";

const NOW = Date.parse("2027-03-03T18:00:00Z");

const session = (values: Partial<RecentIngestSession>): RecentIngestSession => ({
  id: crypto.randomUUID(),
  key_id: "key",
  protocol: "srt",
  started_at: "2027-03-03T14:05:00Z",
  ended_at: "2027-03-03T15:07:09Z",
  last_bitrate_kbps: 4999.6,
  ...values,
});

/** The cells of the table, row by row. */
function rows(sessions: RecentIngestSession[]): string[][] {
  const html = renderToStaticMarkup(<RecentStreams sessions={sessions} keyLabels={{ key: "Phone" }} now={NOW} />);
  const body = html.slice(html.indexOf("<tbody"));
  return [...body.matchAll(/<tr[^>]*>([^]*?)<\/tr>/g)].map((row) =>
    [...row[1]!.matchAll(/<td[^>]*>([^]*?)<\/td>/g)].map((cell) => cell[1]!.replace(/<[^>]*>/g, "")),
  );
}

test("a stream shows when, which key, how, how long and its average bitrate", () => {
  expect(rows([session({})])).toEqual([["3 Mar, 14:05 UTC", "Phone", "SRT", "1h 2m 9s", "5000 kbps"]]);
});

test("the bitrate is named for what it is: the average over the stream", () => {
  const html = renderToStaticMarkup(<RecentStreams sessions={[session({})]} keyLabels={{}} now={NOW} />);
  expect([...html.matchAll(/<th\s[^>]*>([^<]*)</g)].map((match) => match[1])).toEqual([
    "Started",
    "Key",
    "Type",
    "Length",
    "Average bitrate",
  ]);
});

test("a deleted key and a missing bitrate are said in words", () => {
  const [row] = rows([session({ key_id: "gone", protocol: "srtla", last_bitrate_kbps: null })]);
  expect(row).toEqual(["3 Mar, 14:05 UTC", "Deleted key", "SRTLA", "1h 2m 9s", "No data"]);
});

test("an open stream is live, one that never closed is unknown", () => {
  const open = rows([session({ ended_at: null }), session({ ended_at: null, started_at: "2027-03-01T14:05:00Z" })]);
  expect(open.map((row) => row[3])).toEqual(["Live", "Unknown"]);
});

test("streams that couldn't be read don't show as none", () => {
  const failed = renderToStaticMarkup(<RecentStreams sessions={null} keyLabels={{}} now={NOW} />);
  expect(failed).toContain("load your recent streams");
  expect(failed).not.toContain("No streams yet");
  expect(renderToStaticMarkup(<RecentStreams sessions={[]} keyLabels={{}} now={NOW} />)).toContain("No streams yet");
});

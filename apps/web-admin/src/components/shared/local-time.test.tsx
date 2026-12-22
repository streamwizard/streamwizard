import { afterAll, describe, expect, it } from "bun:test";
import { renderToString } from "react-dom/server";
import { LocalTime } from "@/components/shared/local-time";
import type { TimeFormat } from "@/lib/local-time";

const HOME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
afterAll(() => {
  process.env.TZ = HOME_ZONE;
});

function renderIn(timeZone: string, format: TimeFormat, iso = "2026-10-20T23:05:00Z") {
  process.env.TZ = timeZone;
  return renderToString(<LocalTime iso={iso} format={format} className="text-xs" />);
}

// renderToString gives what the server sends, and what the browser renders to compare with it.
describe("LocalTime before hydration", () => {
  it("is the same in every zone, so hydration has nothing to correct", () => {
    for (const format of ["full", "weekday", "clock", "relative"] as const) {
      expect(renderIn("Europe/Amsterdam", format)).toBe(renderIn("UTC", format));
    }
  });

  it("holds the space without showing a time that may be wrong", () => {
    expect(renderIn("Europe/Amsterdam", "clock")).toBe(
      '<time dateTime="2026-10-20T23:05:00Z" class="text-xs invisible">23:05</time>',
    );
  });

  it("doesn't depend on the clock for a relative time", () => {
    const iso = new Date().toISOString();
    expect(renderIn("UTC", "relative", iso)).not.toContain("ago");
    expect(renderIn("UTC", "relative", iso)).not.toContain("just now");
  });
});

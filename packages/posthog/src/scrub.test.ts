import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import type { CaptureResult } from "posthog-js";
import { scrubEvent } from "./scrub";

// A page without a site in front of it belongs to ours; a bare origin is enough.
beforeAll(() => {
  (globalThis as { window?: unknown }).window = { location: { origin: "https://streamwizard.org" } };
});
// bun runs every test file in one process: don't leave a fake window behind.
afterAll(() => {
  delete (globalThis as { window?: unknown }).window;
});

const TOKEN = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ";

function event(properties: Record<string, unknown>): CaptureResult {
  return { uuid: "1", event: "$pageview", properties } as CaptureResult;
}

describe("scrubEvent", () => {
  it("drops every event fired on a preview page", () => {
    expect(scrubEvent(event({ $current_url: `https://streamwizard.org/preview/${TOKEN}` }))).toBeNull();
    expect(scrubEvent(event({ $pathname: `/preview/${TOKEN}` }))).toBeNull();
  });

  it("masks the Discord server a page is about, and keeps which page it is", () => {
    const page = "/dashboard/discord/112233445566778899/alerts";
    const scrubbed = scrubEvent(event({ $current_url: `https://streamwizard.org${page}?saved=1`, $pathname: page, $referrer: `https://streamwizard.org${page}` }));
    expect(scrubbed?.properties).toMatchObject({
      $current_url: "https://streamwizard.org/dashboard/discord/[server]/alerts",
      $pathname: "/dashboard/discord/[server]/alerts",
      $referrer: "https://streamwizard.org/dashboard/discord/[server]/alerts",
    });
    expect(JSON.stringify(scrubbed)).not.toContain("112233445566778899");
  });

  it("masks a preview token in the referrer of a later page", () => {
    const scrubbed = scrubEvent(
      event({
        $current_url: "https://streamwizard.org/pricing",
        $referrer: `https://streamwizard.org/preview/${TOKEN}`,
      }),
    );
    expect(scrubbed?.properties.$referrer).toBe("https://streamwizard.org/preview/[token]");
  });

  it("masks a preview token anywhere in a later event, nested or in person properties", () => {
    const scrubbed = scrubEvent({
      ...event({
        $current_url: "https://streamwizard.org/pricing",
        $prev_pageview_pathname: `/preview/${TOKEN}`,
        $web_vitals_LCP_event: {
          attribution: { navigationURL: `http://localhost:3000/preview/${TOKEN}` },
          entries: [],
        },
      }),
      $set_once: { $initial_current_url: `https://streamwizard.org/preview/${TOKEN}` },
    });
    expect(JSON.stringify(scrubbed)).not.toContain(TOKEN);
    expect(scrubbed?.properties.$prev_pageview_pathname).toBe("/preview/[token]");
    expect(scrubbed?.$set_once?.$initial_current_url).toBe("https://streamwizard.org/preview/[token]");
  });

  it("still strips credential query params", () => {
    const scrubbed = scrubEvent(
      event({ $current_url: "https://streamwizard.org/auth/callback?code=secret&next=/dashboard" }),
    );
    expect(scrubbed?.properties.$current_url).toBe("https://streamwizard.org/auth/callback");
  });

  it("keeps a search out of every property that holds an address", () => {
    const search = "/dashboard/clips?search_query=my+words";
    const scrubbed = scrubEvent({
      ...event({
        $current_url: `https://streamwizard.org${search}`,
        $session_entry_url: `https://streamwizard.org${search}`,
        $external_click_url: "https://clips.twitch.tv/create?q=my+words",
        $elements: [{ tag_name: "a", attr__href: search }],
        $elements_chain: `a.link:attr__class="link"attr__href="${search}"href="${search}"nth-child="2";div:nth-child="1"`,
        $session_entry_ph_keyword: "my words",
      }),
      $set_once: { $initial_current_url: `https://streamwizard.org${search}`, $initial_ph_keyword: "my words" },
    });
    expect(JSON.stringify(scrubbed)).not.toMatch(/my\W+words/);
    expect(scrubbed?.properties.$elements_chain).toBe(
      'a.link:attr__class="link"attr__href="/dashboard/clips"href="/dashboard/clips"nth-child="2";div:nth-child="1"',
    );
  });

  it("leaves the stylesheets in a recording as they are", () => {
    const css = '/* page */ @import "/a.css?v=2"; .a { color: red }';
    const snapshot = { ...event({ $snapshot_data: [{ data: { attributes: { _cssText: css } } }] }), event: "$snapshot" };
    expect(scrubEvent(snapshot as CaptureResult)?.properties.$snapshot_data).toEqual([
      { data: { attributes: { _cssText: css } } },
    ]);
  });

  it("leaves other pages alone", () => {
    const scrubbed = scrubEvent(
      event({ $current_url: "https://streamwizard.org/blog/hello", $pathname: "/blog/hello" }),
    );
    expect(scrubbed?.properties).toEqual({
      $current_url: "https://streamwizard.org/blog/hello",
      $pathname: "/blog/hello",
    });
  });
});

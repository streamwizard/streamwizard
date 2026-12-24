import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { DiscordInviteLink, InviteStat } from "@repo/supabase/queries/discord/servers/invites";
import { ServerOptionsProvider } from "@/components/discord/parts/server-options";
import { inviteOverview } from "@/lib/discord/invites/overview";
import { inviteRange } from "@/lib/discord/invites/ranges";
import { InviteResults } from "./invite-results";

const link = (code: string, name: string | null, gone_at: string | null = null) =>
  ({ code, name, source: "discord", channel_id: null, inviter_discord_user_id: null, gone_at }) as DiscordInviteLink;
const stat = (code: string | null, joined: number, still_here: number, in_crowds = 0) =>
  ({ code, source: null, joined, still_here, in_crowds }) as InviteStat;

function results(links: DiscordInviteLink[], stats: InviteStat[]) {
  const invites = { ...inviteOverview(links, stats), inviters: Promise.resolve(new Map<string, string>()) };
  const html = renderToStaticMarkup(
    <ServerOptionsProvider options={Promise.resolve({ status: "ready", channels: [], roles: [] })}>
      <InviteResults guildId="500000000000000021" invites={invites} range={inviteRange("30d")} isOn />
    </ServerOptionsProvider>,
  );
  return { html, text: html.replace(/<[^>]+>/g, "").replaceAll("&#x27;", "'") };
}

describe("InviteResults", () => {
  test("answers which link brings in the most people, and how many stayed", () => {
    const { text } = results([link("insta", "Instagram"), link("tik", "TikTok")], [stat("insta", 1200, 900), stat("tik", 1, 1)]);
    expect(text).toContain("Instagram brings in the most people: 1,200 people joined in the last 30 days, and 900 are still here (75%).");
    expect(text).toContain("1 joined, 1 still here (100%)");
  });

  test("shows who can't be matched to a link apart, with the reason, and never as the best", () => {
    const { text } = results([link("insta", "Instagram")], [stat(null, 50, 20), stat("insta", 2, 1)]);
    expect(text).toContain("Instagram brings in the most people");
    expect(text).toContain("Link unknown50 people joined, 20 still here (40%)Discord doesn't say which link somebody used");
    expect(results([link("insta", "Instagram")], [stat("insta", 2, 1)]).text).not.toContain("Link unknown");
  });

  test("ranks by everybody who came in, and says who it couldn't follow and why", () => {
    const links = [link("insta", "Instagram"), link("tik", "TikTok")];
    const { text } = results(links, [stat("tik", 40, 30, 6), stat("insta", 35, 35)]);
    expect(text).toContain(
      "TikTok brings in the most people: 40 people joined in the last 30 days. We could follow 34 of them, and 30 are still here.",
    );
    expect(text).toContain("40 joinedWe could follow 34 of them, and 30 are still here.");
    expect(text).toContain("35 joined, 35 still here (100%)");
    expect(text.split("so we can't see who of them stayed")).toHaveLength(2);
    expect(results(links, [stat("insta", 35, 35)]).text).not.toContain("so we can't see who of them stayed");
  });

  test("a link that is gone stays in the list, without a button to copy it", () => {
    const { html, text } = results([link("old", "Old bio", "2026-12-01T00:00:00Z"), link("new", "New bio")], [stat("old", 5, 2)]);
    expect(text).toContain("Old bioGone");
    expect(html).toContain('aria-label="Copy New bio"');
    expect(html).not.toContain('aria-label="Copy Old bio"');
  });

  test("says what to do while nobody joined yet", () => {
    expect(results([], []).text).toContain("Nobody joined in this time. Share a link for each place");
    expect(results([], [stat(null, 3, 3)]).text).toContain("Nobody we could match to a link joined");
  });
});

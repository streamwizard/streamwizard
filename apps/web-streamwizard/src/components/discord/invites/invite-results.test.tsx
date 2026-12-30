import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { DiscordInviteLink, InviteStat } from "@repo/supabase/queries/discord/servers/invites";
import { ServerOptionsProvider } from "@/components/discord/parts/server-options";
import type { SavedInviteExtras } from "@repo/supabase/queries/discord/servers/invite-extras";
import { inviteOverview } from "@/lib/discord/invites/overview";
import { inviteRange } from "@/lib/discord/invites/ranges";
import { InviteResults } from "./invite-results";

const link = (code: string, name: string | null, gone_at: string | null = null) =>
  ({ code, name, source: "discord", channel_id: null, inviter_discord_user_id: null, gone_at }) as DiscordInviteLink;
const stat = (code: string | null, joined: number, still_here: number, in_crowds = 0) =>
  ({ code, source: null, joined, still_here, in_crowds }) as InviteStat;

const ROLE = "500000000000000041";

function results(links: DiscordInviteLink[], stats: InviteStat[], { extras = [], isOn = true }: { extras?: SavedInviteExtras[]; isOn?: boolean } = {}) {
  const setup = { usage: { used: extras.filter(({ isGone }) => !isGone).length, allowed: 10 }, variables: [], normalText: "", textNote: null };
  const invites = { ...inviteOverview(links, stats, extras), inviters: Promise.resolve(new Map<string, string>()), setup };
  const html = renderToStaticMarkup(
    <ServerOptionsProvider options={Promise.resolve({ status: "ready", channels: [], roles: [] })}>
      <InviteResults guildId="500000000000000021" invites={invites} range={inviteRange("30d")} isOn={isOn} />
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

  test("ranks by everybody who came in, and says of how many it knows if they stayed, and why", () => {
    const links = [link("insta", "Instagram"), link("tik", "TikTok")];
    const { text } = results(links, [stat("tik", 40, 30, 6), stat("insta", 35, 35)]);
    expect(text).toContain(
      "TikTok brings in the most people: 40 people joined in the last 30 days. For 34 of them we know if they stayed: 30 are still here.",
    );
    expect(text).toContain("40 joinedFor 34 of them we know if they stayed: 30 are still here.");
    expect(text).toContain("35 joined, 35 still here (100%)");
    expect(text.split("Of those people we can't say who stayed.")).toHaveLength(2);
    expect(results(links, [stat("insta", 35, 35)]).text).not.toContain("we can't say who stayed");
  });

  test("gives no percentage of the people without a known link when some of them came in with a crowd", () => {
    const links = [link("insta", "Instagram")];
    expect(results(links, [stat("insta", 9, 0, 9), stat(null, 5, 2, 2)]).text).toContain(
      "Link unknown5 people joined. For 3 of them we know if they stayed: 2 are still here.",
    );
  });

  test("says that links are equal instead of calling the first one the best", () => {
    const links = [link("insta", "Instagram"), link("tik", "TikTok"), link("tube", "YouTube"), link("site", "Website")];
    const answer = (...stats: InviteStat[]) => results(links, stats).text;
    const two = answer(stat("insta", 7, 7), stat("tik", 7, 2), stat("tube", 3, 3));
    expect(two).toContain("Instagram and TikTok bring in the most people, and they are equal: 7 people joined through each of them in the last 30 days.");
    expect(two).not.toContain("Brings in the most");
    expect(answer(stat("insta", 1, 1), stat("tik", 1, 1), stat("tube", 1, 1))).toContain(
      "Instagram, TikTok and YouTube bring in the most people, and they are equal: 1 person joined through each of them",
    );
    expect(answer(...links.map(({ code }) => stat(code, 2, 1)))).toContain("4 links bring in the most people, and they are equal");
    expect(answer(stat("insta", 7, 7), stat("tik", 7, 2), stat(null, 1, 1))).toContain(
      "Instagram and TikTok bring in the most people we know the link of, and they are equal",
    );
  });

  test("says what isn't in the numbers, as soon as there are numbers", () => {
    const note =
      "Somebody who leaves and comes back counts again. People who joined before you switched this on, or while the bot was offline, aren't counted.";
    expect(results([link("insta", "Instagram")], [stat("insta", 2, 1)]).text).toContain(note);
    expect(results([], [stat(null, 3, 3)]).text).toContain(note);
    expect(results([link("insta", "Instagram")], []).text).not.toContain("comes back");
  });

  test("calls no link the best while the people without a known link can change that", () => {
    const links = [link("insta", "Instagram"), link("tik", "TikTok")];
    const answer = (unknown: number) => results(links, [stat("insta", 9, 9), stat("tik", 4, 4), ...(unknown ? [stat(null, unknown, 0)] : [])]).text;
    for (const sure of [0, 4]) {
      expect(answer(sure)).toContain("Instagram brings in the most people: 9 people joined");
      expect(answer(sure)).toContain("InstagramBrings in the most");
    }
    expect(answer(5)).toContain("Instagram brings in the most people we know the link of: 9 people joined");
    expect(answer(5)).not.toContain("InstagramBrings in the most");
  });

  test("a link that is gone stays in the list, without a button to copy it", () => {
    const { html, text } = results([link("old", "Old bio", "2026-12-01T00:00:00Z"), link("new", "New bio")], [stat("old", 5, 2)]);
    expect(text).toContain("Old bioGone");
    expect(html).toContain('aria-label="Copy New bio"');
    expect(html).not.toContain('aria-label="Copy Old bio"');
  });

  test("says what a link gives, and that it does nothing while tracking is off", () => {
    const links = [link("vip", "VIP club"), link("old", "Old bio", "2026-12-01T00:00:00Z"), link("plain", "Plain")];
    const one = { roleId: ROLE, welcomeText: "Hi", isGone: false, name: null };
    const extras = [{ ...one, code: "vip" }, { ...one, code: "old", roleId: null, isGone: true }];
    const on = results(links, [], { extras });
    expect(on.text).toContain("Gives a role · Has its own welcome text");
    expect(on.text).toContain("Had its own welcome text");
    expect(on.html).toContain('aria-label="Set up Plain"');
    expect(on.text).not.toContain("Invite tracking is off");
    expect(results(links, [], { extras, isOn: false }).text).toContain("Invite tracking is off");
    expect(results(links, [], { extras: extras.slice(1), isOn: false }).text).not.toContain("Invite tracking is off");
  });

  test("says what to do while nobody joined yet", () => {
    expect(results([], []).text).toContain("Nobody joined in this time. Share a link for each place");
    expect(results([], [stat(null, 3, 3)]).text).toContain("Nobody we could match to a link joined");
  });
});

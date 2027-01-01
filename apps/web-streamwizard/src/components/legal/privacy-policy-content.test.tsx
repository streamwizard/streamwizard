import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PrivacyPolicyContent } from "./privacy-policy-content";

// The policy exists twice, as the Normal and the Gen-Z tab. What we collect and
// how long we keep it has to be in both.

const { normal, genz } = PrivacyPolicyContent().props;
const plain = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").toLowerCase();
const text = (version: React.ReactNode) => plain(renderToStaticMarkup(version));

/** The text under the heading that has these words in it, up to the next heading. */
function under(version: React.ReactNode, heading: string): string {
  const parts = renderToStaticMarkup(version).split(/<h[1-6][^>]*>/);
  const found = parts.map((part) => part.split(/<\/h[1-6]>/)).find(([title = ""]) => plain(title).includes(heading));
  return plain(found?.[1] ?? "");
}

describe.each([["normal", text(normal)], ["Gen-Z", text(genz)]])("the %s privacy policy", (_name, policy) => {
  test("says what the diagnostics of the phone app hold and that only a tap sends them", () => {
    const section = policy.split("diagnostics from the phone app")[1] ?? "";
    for (const part of ["tap send", "phone model", "crash reports", "location", "gps route", "our team reads"]) expect(section).toContain(part);
  });

  test("names how long they stay (docs/compliance-workflows.md 1.3 has the same period)", () => {
    expect(policy).toMatch(/diagnostics (you|u) send from the phone app: (deleted|gone) 30 days after (you|u) send them/);
  });
});

describe.each([["normal", normal], ["Gen-Z", genz]])("the phone app's crash reports in the %s privacy policy", (name, version) => {
  test("says that they go by themselves, what they hold and how to turn them off", () => {
    const section = under(version, name === "normal" ? "error & performance data" : "when things go wrong");
    // "Send crash reports" is the title of the switch (CrashReportsRow.kt).
    for (const part of ["by itself", "phone model", "country", "random number", "stream keys", "settings, account, send crash reports"]) expect(section).toContain(part);
  });

  test("names Sentry as a company outside the EU", () => {
    expect(under(version, "8. ")).toMatch(/sentry \(us\).*signed (data processing agreement|dpa)/);
  });
});

describe.each([["normal", normal], ["Gen-Z", genz]])("the Discord bot in the %s privacy policy", (name, version) => {
  test("names what we save about members of a streamer's server, per feature", () => {
    const section = under(version, "discord servers of streamers");
    const kinds: Record<string, (string | RegExp)[]> = {
      tickets: [
        "messages",
        /discord names? (and|\+) avatar/,
        "filled in",
        "comment",
        "images up to 500 kb, 20 per ticket",
        "manage the server",
        /took the ticket, the people in it and the (server's )?administrators/,
        /(if you )?opened the ticket(, you|\? then u) can get the file too/,
        /when the ticket closes/,
        "deleted messages",
        "exact address",
      ],
      "invite links": ["discord id", "through which link", "leave the server", "numbers per link"],
      roles: ["being live", "channel points", "twitch id or both", "until when", "for a day"],
      "voice channels": ["locked or hidden", "kept out", "unless the streamer turned that off", "for (the )?next time", "renaming channels"],
      workflows: [
        "use a command",
        "press a button",
        "join or leave",
        "agree to (its|the) rules",
        "boost",
        "lose a role",
        "join or leave a voice channel",
        "your roles|ur roles",
        /when (yo)?u joined/,
        /when (yo)?u made (yo)?ur discord account/,
        "if (yo)?u boost the server",
        "typed with a command",
      ],
    };
    for (const [kind, parts] of Object.entries(kinds)) {
      const item = section.split(` ${kind}. `)[1] ?? "";
      for (const part of parts) expect(item).toMatch(new RegExp(part));
    }
  });

  test("says what we don't save there", () => {
    const section = under(version, "discord servers of streamers");
    expect(section).toMatch(/moderation log|mod log/);
    expect(section).toContain("our analytics");
    expect(section).toContain("we only save the ones in tickets");
    expect(section).toMatch(/list of members.*we don't save that list/);
  });

  test("says what is counted per member there, that they are told first, and how to say no", () => {
    const section = under(version, "discord servers of streamers");
    for (const part of [
      /off until they turn it on, and the bot (then first )?posts a message about it in their server/,
      "discord id and per day",
      /(don't save in|not) which channel/,
      "/leaderboard",
      /use \/privacy delete in that server\. it deletes (your|ur) numbers there and stops the counting/,
      "after 90 days",
    ]) {
      expect(section).toMatch(part);
    }
  });

  test("says what our own server counts, who sees it and how to stop it", () => {
    const section = under(version, name === "normal" ? "your activity in our discord server" : "how active u are in our discord");
    for (const part of ["discord id", "/leaderboard", "/privacy delete", "after 13 months"]) expect(section).toContain(part);
  });

  test("says what connecting Twitch and Discord saves, who sees it and how to undo it", () => {
    const section = under(version, "connecting twitch and discord as a viewer");
    for (const part of [
      "discord id",
      "login and display name of the twitch account",
      "which servers with our bot",
      "ends by itself within a week",
      "we ask twitch if",
      /those streamers can see which twitch account is (yours|urs)/,
      "undo",
      "takes back the roles",
      "history of a streamer's workflows",
    ]) {
      expect(section).toMatch(part);
    }
  });

  // docs/compliance-workflows.md 1.3 has the same periods.
  test.each([
    ["tickets", /12 months after the ticket closes.*(goes for|for) tickets in a streamer's server/],
    ["who took and closed a ticket", /number, and so do the dates and the discord name and id of who took and who closed the ticket/],
    ["the connection", /connected twitch and discord( account)?: until (you|u) undo the connection/],
    ["roles that are off", /as long as (you|u) have the role, and 7 days after it is off/],
    ["roles of somebody who left", /until its end date, or 180 days if it has none/],
    ["roles that wait for the connection", /30 days for channel points, 7 to 180 days from a workflow/],
    ["role changes", /our bot changed a role of (yours|urs): 1 day/],
    ["how somebody joined", /discord id is (deleted|gone) when (you|u) leave/],
    ["invite links", /brought nobody in is (deleted|gone) after 1 day/],
    ["voice channels", /(deleted|gone) with the channel.*\/voice-reset.*renaming channels stays until/],
    ["posts", /record of it (after|is gone after) 90 days, and of a planned stream 30 days after it started/],
    ["servers the bot left", /ticket files included, is (deleted|gone) 30 days later/],
    ["servers that another account takes over", /or another account adds our bot to that server/],
    ["servers of streamers who may no longer use it", /leaves their server about 14 days later.*turns it off in a server, it leaves right away/],
    ["blocked servers", /don't allow our bot in: the id of the server, the reason/],
    ["activity in our own server", /in our own discord( server)?: 13 months, or until (you|u) leave or use \/privacy delete/],
    ["who doesn't want to be counted", /don't want to be counted in a server: until (you|u) change that/],
    ["workflow runs", /workflow run history: (kept for the number of days|stays for as many days)/],
  ])("names how long we keep %s", (_what, period) => {
    expect(under(version, "5. ")).toMatch(period);
  });

  test("names the cookies and how long they stay", () => {
    expect(under(version, "7. cookies")).toMatch(/discord cookies \(streamwizard\)\. strictly necessary\. .*for 10 minutes/);
  });

  test("tells people without an account how to use their rights", () => {
    const section = under(version, "6. ");
    expect(section).toMatch(/no streamwizard account\?/);
    expect(section).toMatch(/email us with (your|ur) discord id/);
    expect(section).toMatch(/in a server with our bot, \/privacy shows what we keep about (you|u) there/);
    for (const part of ["stop the counting", "download what we have"]) expect(section).toContain(part);
  });

  test("has a legal basis for the bot and the connection", () => {
    const section = under(version, "3. why we");
    expect(section).toMatch(/for the streamer who added it (performance of a contract|contract performance)/);
    expect(section).toMatch(/tickets, roles, invite links, voice channels, workflows and activity numbers legitimate interest/);
    expect(section).toMatch(/counting how active (members|ppl) are in our own discord( server)? legitimate interest/);
    expect(section).toMatch(/what (you|u) are in a streamer's channel consent/);
  });
});

import { afterAll, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { GivenRolesProvider } from "@/components/discord/parts/given-roles";
import { ServerOptionsProvider } from "@/components/discord/parts/server-options";
import type { ServerOptions } from "@/lib/discord/picker-options";
import { FIRST_PANEL } from "@/lib/discord/tickets/panel";
import { fromSubjectDraft, NEW_SUBJECT } from "@/lib/discord/tickets/subject-form";
import type { PanelRow, SubjectRow } from "@/server/discord/tickets/page-data";
import type { LobbyRow, StatRow } from "@/server/discord/voice/page-data";

// The forms ask the router to stay when something isn't saved.
const realNavigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => ({}) }));
afterAll(() => void mock.module("next/navigation", () => realNavigation));

const { PanelPreview } = await import("@/components/discord/tickets/panel-preview");
const { Panels, Subjects } = await import("@/components/discord/tickets/ticket-lists");
const { TicketsHead } = await import("@/components/discord/tickets/tickets-head");
const { TicketSetUp } = await import("@/components/discord/tickets/ticket-set-up");
const { Lobbies } = await import("@/components/discord/voice/lobbies");
const { StatChannels } = await import("@/components/discord/voice/stat-channels");
const { StatForm } = await import("@/components/discord/voice/stat-form");

const GUILD = "500000000000000021";
const [HELP, LOBBY, GONE] = ["31", "33", "99"];
const READY: ServerOptions = {
  status: "ready",
  channels: [
    { value: HELP, label: "#help", kind: "text" },
    { value: LOBBY, label: "Join to create", kind: "voice" },
  ],
  roles: [{ value: "41", label: "Mods", notGiven: null, notGivenToMods: null, mentionable: false }],
};
const UNREAD: ServerOptions = { status: "unread", text: "Discord didn't answer." };

async function draw(node: ReactNode, options: ServerOptions = READY): Promise<string> {
  const page = (
    <ServerOptionsProvider options={Promise.resolve(options)}>
      <GivenRolesProvider given={Promise.resolve([])}>{node}</GivenRolesProvider>
    </ServerOptionsProvider>
  );
  const stream = await renderToReadableStream(page);
  await stream.allReady;
  return (await new Response(stream).text()).replaceAll("&#x27;", "'").replaceAll("&quot;", '"').replace(/<!--.*?-->/g, "");
}

const text = { ...FIRST_PANEL, buttonEmoji: "" };
const panel = (changed: Partial<PanelRow>): PanelRow => ({ id: "p1", saved: { name: "Main panel", ...text, subjectIds: ["s1"], channelId: HELP }, posted: true, problems: [], ...changed });
const subject = (changed: Partial<SubjectRow["saved"]>, onPanel = true): SubjectRow => ({
  id: "s1",
  saved: { ...fromSubjectDraft(NEW_SUBJECT), name: "Question", emoji: "❓", questions: [], ...changed },
  onPanel,
  problems: [],
});
const lobby = (channelId: string, problems: string[] = []): LobbyRow => ({
  id: channelId,
  saved: { channelId, categoryId: null, nameTemplate: "{displayname}'s room", userLimit: 1, remember: true },
  problems,
});
const stat = (shows: string | null): StatRow => ({ id: "st", channelId: LOBBY, saved: { kind: "members", before: "Members: ", after: "" }, shows, problems: [] });

describe("panels", () => {
  const panels = (rows: PanelRow[], allowed = 3, options: ServerOptions = READY) => draw(<Panels guildId={GUILD} panels={rows} subjects={[]} usage={{ used: rows.length, allowed }} />, options);

  test("a posted one names its channel, one that isn't says what to do", async () => {
    expect(await panels([panel({})])).toContain("In #help");
    expect(await panels([panel({ posted: false })])).toContain("Not in Discord. Open it, pick a channel and post it.");
  });

  test("a full plan takes the button away and says why", async () => {
    const html = await panels([panel({})], 1);
    expect(html).toContain("1 of 1");
    expect(html).toContain("You're using all the panels of your plan.");
    expect(html).not.toContain("Add a panel");
    expect(await panels([panel({})])).toContain("Add a panel");
  });

  test("what is wrong with one stands next to it", async () => {
    expect(await panels([panel({ problems: ["Somebody deleted it in Discord. Post it again."] })])).toContain("Somebody deleted it in Discord. Post it again.");
  });
});

test("a subject nobody can pick says so", async () => {
  const subjects = (row: SubjectRow) => draw(<Subjects guildId={GUILD} subjects={[row]} team={{ staffRoleId: "41", blockedRoleIds: [], sendCopy: true }} />);
  expect(await subjects(subject({}))).toContain("No questions<");
  expect(await subjects(subject({}, false))).toContain("No panel offers it yet.");
  expect(await subjects(subject({ enabled: false }))).toContain("nobody can pick it");
});

test("the preview shows what the bot posts for each way to pick", async () => {
  const subjects = [
    { name: "Question", emoji: null },
    { name: "Report", emoji: null },
  ];
  const preview = (layout: typeof text.layout, offered = subjects) => draw(<PanelPreview panel={{ ...text, buttonLabel: "Talk to us", layout }} subjects={offered} />);
  expect(await preview("button")).toContain("Talk to us");
  const buttons = await preview("buttons");
  expect(buttons).toContain("Question");
  expect(buttons).toContain("Report");
  expect(buttons).not.toContain("Talk to us");
  expect(await preview("menu")).toContain("What is it about?");
});

test("the set-up waits for a role and a channel", async () => {
  const html = await draw(<TicketSetUp guildId={GUILD} started={{ staffRoleId: null, discordCategoryId: null }} />);
  expect(html).toContain("Pick a role and a channel first.");
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*Post<\/button>/);
});

test("tickets that miss a permission get the button to add it", async () => {
  const head = (missesPermission: boolean) => draw(<TicketsHead guildId={GUILD} enabled openTickets={2} problems={[]} missesPermission={missesPermission} />);
  expect(await head(true)).toContain("Add permissions");
  const html = await head(false);
  expect(html).not.toContain("Add permissions");
  expect(html).toContain("2 open tickets right now");
});

describe("lobbies", () => {
  const lobbies = (rows: LobbyRow[], options: ServerOptions = READY, voiceIsOn = true) =>
    draw(<Lobbies guildId={GUILD} lobbies={rows} usage={{ used: rows.length, allowed: 2 }} voiceIsOn={voiceIsOn} />, options);

  test("are called what their channel is called in Discord", async () => {
    const html = await lobbies([lobby(LOBBY, ["Give the bot Move Members."])]);
    expect(html).toContain("Join to create");
    expect(html).toContain('New channels like "Wumpus\'s room", 1 person');
    expect(html).toContain("Give the bot Move Members.");
  });

  test("are only called deleted when Discord said so", async () => {
    expect(await lobbies([lobby(GONE)])).toContain("Hidden or deleted channel");
    const html = await lobbies([lobby(GONE)], UNREAD);
    expect(html).toContain("A channel in your server");
    expect(html).not.toContain("deleted");
  });

  test("the first one starts with its form open", async () => {
    expect(await lobbies([], READY, false)).toContain("Voice channel people join");
    expect(await lobbies([lobby(LOBBY)])).not.toContain("Voice channel people join");
  });
});

test("a new number says when it comes", async () => {
  const stats = (shows: string | null) => draw(<StatChannels guildId={GUILD} stats={[stat(shows)]} usage={{ used: 1, allowed: 3 }} statsAreOn />);
  expect(await stats(null)).toContain("The first number comes within about ten minutes.");
  expect(await stats("Members: 5")).not.toContain("The first number");
});

test("a saved number says how it gets to another channel, a new one lets them pick", async () => {
  const howToMove = "For another channel, stop showing it here and add the new one.";
  const [saved, fresh] = await Promise.all([draw(<StatForm guildId={GUILD} stat={stat("Members: 5")} />), draw(<StatForm guildId={GUILD} stat={null} />)]);
  expect([saved.includes(howToMove), saved.includes("Pick a voice channel")]).toEqual([true, false]);
  expect([fresh.includes(howToMove), fresh.includes("Pick a voice channel")]).toEqual([false, true]);
});

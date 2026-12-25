import { afterAll, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { DEFAULT_TICKET_MESSAGES } from "@repo/discord-message";
import { GivenRolesProvider } from "@/components/discord/parts/given-roles";
import { ServerOptionsProvider } from "@/components/discord/parts/server-options";
import type { ServerOptions } from "@/lib/discord/picker-options";
import { FIRST_DAYS, NO_DAYS } from "@/lib/discord/tickets/hours";
import { fromSubjectDraft, NEW_SUBJECT, type SubjectDraft } from "@/lib/discord/tickets/subject-form";
import type { SavedHours, SubjectRow } from "@/server/discord/tickets/page-data";
import { RoleFactsProvider } from "./role-warnings";
import type { TeamSettings } from "./subject-options";

// The forms ask the router to stay when something isn't saved.
const realNavigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => ({}) }));
afterAll(() => void mock.module("next/navigation", () => realNavigation));

const { BotText } = await import("./bot-text");
const { MoreSettings } = await import("./more-settings");
const { SubjectForm } = await import("./subject-form");
const { SubjectOptions } = await import("./subject-options");
const { Subjects } = await import("./ticket-lists");
const { TicketSettingsForm } = await import("./ticket-settings-form");

const GUILD = "500000000000000021";
const [MODS, FANS] = ["41", "42"];
const role = (value: string, label: string) => ({ value, label, notGiven: null, notGivenToMods: null, mentionable: true });
const READY: ServerOptions = { status: "ready", channels: [], roles: [role(MODS, "Mods"), role(FANS, "Fans")] };
const team: TeamSettings = { staffRoleId: MODS, blockedRoleIds: [], sendCopy: true };

interface Now {
  options?: ServerOptions;
  /** How many people have each role, or null when Discord didn't say. */
  members?: Record<string, number> | null;
  pingsEveryRole?: boolean;
}
async function draw(node: ReactNode, { options = READY, members = { [MODS]: 2, [FANS]: 9 }, pingsEveryRole = true }: Now = {}): Promise<string> {
  const page = (
    <ServerOptionsProvider options={Promise.resolve(options)}>
      <GivenRolesProvider given={Promise.resolve([])}>
        <RoleFactsProvider facts={Promise.resolve({ members, pingsEveryRole })}>{node}</RoleFactsProvider>
      </GivenRolesProvider>
    </ServerOptionsProvider>
  );
  const stream = await renderToReadableStream(page);
  await stream.allReady;
  return (await new Response(stream).text()).replaceAll("&#x27;", "'").replaceAll("&quot;", '"').replace(/<!--.*?-->/g, "");
}

const subject = (changed: Partial<SubjectDraft> = {}): SubjectRow => ({ id: "s1", saved: fromSubjectDraft({ ...NEW_SUBJECT, name: "Question", ...changed }), onPanel: true, problems: [] });

describe("a subject that needs a role", () => {
  const row = <Subjects guildId={GUILD} subjects={[subject({ requiredRoleIds: [FANS] })]} team={team} />;

  test("says it in the list when nobody has that role", async () => {
    expect(await draw(row, { members: { [MODS]: 2 } })).toContain("they need Fans, and nobody has that role");
    expect(await draw(row)).not.toContain("Nobody can open");
  });

  test("says nothing when Discord didn't answer", async () => {
    expect(await draw(row, { members: null })).not.toContain("Nobody can open");
    expect(await draw(row, { members: {}, options: { status: "unread", text: "Discord didn't answer." } })).not.toContain("Nobody can open");
  });
});

test("the order can be changed once there is more than one subject", async () => {
  const list = (rows: SubjectRow[]) => draw(<Subjects guildId={GUILD} subjects={rows} team={team} />);
  expect(await list([subject()])).not.toContain("Change order");
  expect(await list([subject(), { ...subject(), id: "s2" }])).toContain("Change order");
});

test("the team's role in the list of blocked roles is said next to it", async () => {
  const form = (blockedRoleIds: string[]) =>
    draw(<TicketSettingsForm guildId={GUILD} saved={{ staffRoleId: MODS, discordCategoryId: "35", maxOpenPerMember: null, blockedRoleIds, hideTaken: false }} />);
  expect(await form([MODS])).toContain("so they can't open a ticket themselves");
  expect(await form([FANS])).not.toContain("can't open a ticket themselves");
});

test("a team that gets no ping is said at its role", async () => {
  const form = <TicketSettingsForm guildId={GUILD} saved={{ staffRoleId: MODS, discordCategoryId: "35", maxOpenPerMember: null, blockedRoleIds: [], hideTaken: false }} />;
  const options: ServerOptions = { status: "ready", channels: [], roles: [{ ...role(MODS, "Mods"), mentionable: false }] };
  expect(await draw(form, { options, pingsEveryRole: false })).toContain("Mods doesn't get a ping from the bot");
  expect(await draw(form, { options })).not.toContain("get a ping");
});

test("everything new is behind More options", async () => {
  const html = await draw(<SubjectForm guildId={GUILD} subject={null} team={team} />);
  expect(html).toContain("More options");
  expect(html).not.toContain("Who can open one");
});

test("a rating that can't be asked says why", async () => {
  const form = (sendCopy: boolean) => draw(<SubjectForm guildId={GUILD} subject={null} team={{ ...team, sendCopy }} />);
  expect(await form(false)).toContain("So nobody gets asked.");
  expect(await form(true)).not.toContain("So nobody gets asked.");
});

test("the options show what the channel is called and what the first message says", async () => {
  const options = (changed: Partial<SubjectDraft>) =>
    draw(<SubjectOptions id={(field) => field} draft={{ ...NEW_SUBJECT, name: "Giveaway prize", ...changed }} change={() => {}} team={team} disabled={false} />);
  const html = await options({ channelName: "[ticket.category]-[ticket.number]", opening: "Hi [member.mention]!", pingRoleIds: [FANS] });
  expect(html).toContain("#giveaway-prize-0042");
  expect(html).toContain("Hi @Wumpus!");
  expect(html).toContain("Fans gets a ping, but can't see these tickets.");
  expect(await options({ pingRoleIds: [FANS], staffRoleIds: [FANS] })).not.toContain("gets a ping, but");
});

test("what the example of a text doesn't show stands under it", async () => {
  const text = (value: string) =>
    draw(<BotText id="text" label="Text" value={value} max={100} variables={{ offered: [], known: [] }} note="Not always." disabled={false} onChange={() => {}} />);
  expect(await text("Bye!")).toContain("Not always.");
  expect(await text("")).not.toContain("Not always.");
});

test("the settings that can stay as they are say what they do now", async () => {
  const { workingHoursNotice: notice, ...texts } = DEFAULT_TICKET_MESSAGES;
  const closing = { closeMode: "request", questionHours: 24, remindAfterHours: 48, closeAfterHours: 24, closeWhenMemberLeaves: false, sendCopy: true, texts } as const;
  const hours: SavedHours = { enabled: false, timeZone: null, days: NO_DAYS, notice };
  const settings = (now: Partial<SavedHours>, quiet: 48 | null = 48) => draw(<MoreSettings guildId={GUILD} closing={{ ...closing, remindAfterHours: quiet }} hours={{ ...hours, ...now }} />);
  const html = await settings({});
  expect(html).toContain("Your team closes them, and members can ask for it. Quiet ones get a reminder after 2 days and close 1 day later.");
  expect(html).toContain("The bot doesn't say when your team is away.");
  const other = await settings({ enabled: true, days: FIRST_DAYS }, null);
  expect(other).toContain("Quiet ones stay open.");
  expect(other).toContain("Your team is there every day.");
});

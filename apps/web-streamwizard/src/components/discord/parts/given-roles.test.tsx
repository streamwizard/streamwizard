import { afterAll, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { RoleFactsProvider } from "@/components/discord/tickets/role-warnings";
import type { ServerOptions } from "@/lib/discord/picker-options";
import { NEW_SUBJECT } from "@/lib/discord/tickets/subject-form";
import { GivenRolesProvider } from "./given-roles";
import { ServerOptionsProvider } from "./server-options";

// The forms ask the router to stay when something isn't saved.
const realNavigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => ({}) }));
afterAll(() => void mock.module("next/navigation", () => realNavigation));

const { SubjectOptions } = await import("@/components/discord/tickets/subject-options");
const { TicketSetUp } = await import("@/components/discord/tickets/ticket-set-up");
const { TicketSettingsForm } = await import("@/components/discord/tickets/ticket-settings-form");
const { VoiceStaffForm } = await import("@/components/discord/voice/voice-staff-form");

const GUILD = "500000000000000021";
const [MODS, FANS] = ["41", "42"];
const role = (value: string, label: string) => ({ value, label, notGiven: null, notGivenToMods: null, mentionable: true });
const READY: ServerOptions = { status: "ready", channels: [], roles: [role(MODS, "Mods"), role(FANS, "Fans")] };

async function draw(node: ReactNode, given: string[] | null, options: ServerOptions = READY): Promise<string> {
  const page = (
    <ServerOptionsProvider options={Promise.resolve(options)}>
      <GivenRolesProvider given={Promise.resolve(given)}>
        <RoleFactsProvider facts={Promise.resolve({ members: null, pingsEveryRole: null })}>{node}</RoleFactsProvider>
      </GivenRolesProvider>
    </ServerOptionsProvider>
  );
  const stream = await renderToReadableStream(page);
  await stream.allReady;
  return (await new Response(stream).text()).replaceAll("&#x27;", "'").replace(/<!--.*?-->/g, "");
}

const team = { staffRoleId: MODS, blockedRoleIds: [], sendCopy: true };
const settings = { staffRoleId: MODS, discordCategoryId: "35", maxOpenPerMember: null, blockedRoleIds: [FANS], hideTaken: false };

describe("a role the bot gives by itself, picked for a team", () => {
  test.each([
    ["who answers tickets", <TicketSettingsForm key="settings" guildId={GUILD} saved={settings} />, "read your tickets"],
    ["the first set-up of tickets", <TicketSetUp key="set-up" guildId={GUILD} started={{ staffRoleId: MODS, discordCategoryId: null }} />, "read your tickets"],
    [
      "who else answers a subject",
      <SubjectOptions key="subject" id={(field) => field} draft={{ ...NEW_SUBJECT, name: "Prize", staffRoleIds: [MODS] }} change={() => {}} team={{ ...team, staffRoleId: FANS }} disabled={false} />,
      "read your tickets",
    ],
    ["who manages voice channels", <VoiceStaffForm key="voice" guildId={GUILD} staffRoleIds={[MODS]} />, "manage every member's voice channel"],
  ])("%s: says what everybody who has it can do", async (_where, form, can) => {
    expect(await draw(form, [MODS])).toContain(`The bot gives Mods to people by itself. With that role picked here, everybody who has it can ${can}`);
    // Fans isn't picked for the team, only as a role that can't open a ticket or as another team.
    expect(await draw(form, [FANS])).not.toContain("to people by itself");
  });

  test("nothing is said when the database or Discord didn't answer", async () => {
    const form = <VoiceStaffForm guildId={GUILD} staffRoleIds={[MODS]} />;
    expect(await draw(form, null)).not.toContain("to people by itself");
    expect(await draw(form, [MODS], { status: "unread", text: "Discord didn't answer." })).not.toContain("to people by itself");
  });
});

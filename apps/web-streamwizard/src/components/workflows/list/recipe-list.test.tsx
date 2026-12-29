import { afterAll, expect, mock, test } from "bun:test";
import { DISCORD_TEMPLATES } from "@repo/workflows/templates/discord-templates";
import { WORKFLOW_TEMPLATES } from "@repo/workflows/templates/templates";
import { renderToStaticMarkup } from "react-dom/server";
import type { DiscordServerChoices } from "@/lib/workflows/discord-choices";

// Spread the real exports: bun shares module mocks across test files.
const realNavigation = await import("next/navigation");
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => ({ push: () => {} }) }));
afterAll(() => mock.restore());

const { RecipeList } = await import("./recipe-list");
const { ChannelForm, pickedDiscord } = await import("@/components/shared/workflows/template-channel-dialog");

const gallery = (bot: "none" | "add" | "ready") => renderToStaticMarkup(<RecipeList look="card" bot={bot} />);
const buttonsOff = (html: string) => (html.match(/<button[^>]* disabled=""/g) ?? []).length;

test("the Discord templates have a group of their own, and every template is there once", () => {
  const html = gallery("ready");
  expect(html.match(/<button/g)).toHaveLength(WORKFLOW_TEMPLATES.length);
  const [stream, discord] = html.split(">Discord</h3>");
  expect(stream).toContain("Thank raiders<");
  expect(discord).toContain("Thank raiders in Discord");
  expect(discord!.match(/<button/g)).toHaveLength(DISCORD_TEMPLATES.length);
  expect(buttonsOff(html)).toBe(0);
});

test("without the bot the Discord templates stay visible, and say what is missing", () => {
  const add = gallery("add");
  expect(add).toContain('href="/dashboard/discord"');
  expect(add).toContain("Add the bot first");
  expect(add).toContain("Thank raiders in Discord");
  expect(buttonsOff(add)).toBe(DISCORD_TEMPLATES.length);
  const none = gallery("none");
  expect(none).toContain("invite only");
  expect(none).not.toContain("Add the bot first");
});

const server = (id: string, channelId: string): DiscordServerChoices => ({
  id,
  name: `Server ${id}`,
  channels: [{ id: channelId, name: "#general", category: null, isAnnouncement: false }],
  forums: [],
  voices: [],
  roles: [],
  problem: null,
});
const home = server("1", "11");
const second = server("2", "22");

test("a picked channel brings its server along when there is more than one", () => {
  expect(pickedDiscord([home], "11")).toEqual({ channelId: "11" });
  expect(pickedDiscord([home, second], "22")).toEqual({ serverId: "2", channelId: "22" });
});

test("a workflow can only be made without a channel by leaving it for later, also when Discord doesn't answer", () => {
  const html = renderToStaticMarkup(<ChannelForm servers={[{ ...home, channels: [], problem: "Discord didn't answer." }]} busy={false} onMake={() => {}} />);
  expect(html).toContain("Discord didn&#x27;t answer.");
  expect(html).toMatch(/<button[^>]* disabled=""[^>]*>Make workflow/);
  expect(html).not.toMatch(/<button[^>]* disabled=""[^>]*>Pick it later/);
});

import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { UserPreferencesForm } from "./user-preferences-form";

test("each switch is named by the label next to it", () => {
  const html = renderToStaticMarkup(<UserPreferencesForm UserPreferences={null} discordLinked />);
  const switches = (html.match(/<button[^>]*role="switch"[^>]*>/g) ?? []).map((tag) => tag.match(/ id="([^"]+)"/)?.[1]);
  const labels = new Map([...html.matchAll(/<label[^>]* for="([^"]+)"[^>]*>([^<]+)</g)].map((match) => [match[1]!, match[2]!] as const));
  expect(switches).toHaveLength(6);
  expect(switches.map((id) => id && labels.get(id))).toEqual([
    expect.stringContaining("Sync Twitch clips"),
    "Show my clips on streamwizard.org",
    "Enable memes",
    "Show stream stats",
    "Post in the StreamWizard Discord when I go live",
    "Show me as live in the StreamWizard Discord",
  ]);
});

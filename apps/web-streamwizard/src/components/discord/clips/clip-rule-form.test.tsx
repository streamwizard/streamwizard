import { afterAll, describe, expect, mock, test } from "bun:test";
import { renderToReadableStream } from "react-dom/server";
import { ServerOptionsProvider } from "@/components/discord/parts/server-options";
import type { ChannelOption } from "@/lib/discord/picker-options";
import type { ClipRuleDraft } from "@/lib/discord/clips/rule-form";

// The form asks the router to stay when something isn't saved.
const realNavigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => ({}) }));
afterAll(() => void mock.module("next/navigation", () => realNavigation));

const { ClipRuleForm } = await import("./clip-rule-form");

const FOLDER = "5b2f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const channel = { name: "Koala", login: "koala", url: "https://www.twitch.tv/koala" } as never;

const CHANNELS: ChannelOption[] = [
  { value: "1", label: "#general", kind: "text" },
  { value: "2", label: "#news", kind: "announcement" },
];

async function draw(saved: Partial<ClipRuleDraft> | null): Promise<string> {
  const rule = saved && {
    id: "a",
    saved: { channelId: "1", scope: "all" as const, folderId: null, minViews: "0", text: "", sendToFollowers: false, ...saved },
    postsFrom: "2026-10-01T12:00:00Z",
    problems: [],
  };
  const stream = await renderToReadableStream(
    <ServerOptionsProvider options={Promise.resolve({ status: "ready", channels: CHANNELS, roles: [] })}>
      <ClipRuleForm guildId="500000000000000021" rule={rule} folders={[{ value: FOLDER, label: "Best of" }]} channel={channel} enabled isOnly />
    </ServerOptionsProvider>,
  );
  await stream.allReady;
  return (await new Response(stream).text()).replaceAll("&#x27;", "'").replaceAll("<!-- -->", "").replace(/<\/?time[^>]*>/g, "");
}

describe("which clips a rule says it posts", () => {
  test("every clip: the ones that are made from then on", async () => {
    expect(await draw(null)).toContain("Only clips made after you save this go to Discord. Older ones never do.");
    expect(await draw({})).toContain("Only clips made after Oct 1, 2026, 12:00 PM UTC go to Discord. Older ones never do.");
  });

  test("a folder: the ones that are put in it from then on, however old they are", async () => {
    const html = await draw({ scope: "folder", folderId: FOLDER });
    expect(html).toContain("Only clips you put in the folder after Oct 1, 2026, 12:00 PM UTC go to Discord. The ones that were in it before don't.");
    expect(html).not.toContain("Older ones never do");
  });
});

test("sending to servers that follow the channel is only offered for an announcement channel", async () => {
  const SWITCH = "Also send to servers that follow this channel";
  expect(await draw({ channelId: "1", sendToFollowers: true })).not.toContain(SWITCH);
  expect(await draw({ channelId: "2" })).toContain(SWITCH);
});

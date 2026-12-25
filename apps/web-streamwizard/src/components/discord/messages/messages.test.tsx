import { describe, expect, test } from "bun:test";
import { renderToReadableStream } from "react-dom/server";
import type { ReactNode } from "react";
import { createMessage } from "@repo/discord-message";
import { ServerOptionsProvider } from "@/components/discord/parts/server-options";
import { messageVariables } from "@/lib/discord/messages/design";
import { startMessage } from "@/lib/discord/messages/starting-points";
import type { ServerOptions } from "@/lib/discord/picker-options";
import { ChannelName } from "./channel-name";
import { DesignField } from "./design-field";
import { PostCard } from "./post-card";

const CHANNEL = "500000000000000031";
const ROLE = "500000000000000041";
const TWITCH_ROLE = "500000000000000043";
const ready: ServerOptions = {
  status: "ready",
  channels: [{ value: CHANNEL, label: "#rules", kind: "text" }],
  roles: [
    { value: ROLE, label: "Events", notGiven: "It is above the bot's own role.", notGivenToMods: null, mentionable: false },
    { value: TWITCH_ROLE, label: "Subscribers", notGiven: null, notGivenToMods: null, mentionable: false },
  ],
};
const unread: ServerOptions = { status: "unread", text: "Discord didn't answer." };

async function draw(node: ReactNode, options: ServerOptions): Promise<string> {
  const stream = await renderToReadableStream(<ServerOptionsProvider options={Promise.resolve(options)}>{node}</ServerOptionsProvider>);
  await stream.allReady;
  return (await new Response(stream).text()).replaceAll("&#x27;", "'").replaceAll("&quot;", '"').replaceAll("<!-- -->", "");
}

test("a channel is only called deleted when Discord said so", async () => {
  expect(await draw(<ChannelName id={CHANNEL} />, ready)).toContain("#rules");
  expect(await draw(<ChannelName id="1" />, ready)).toContain("a hidden or deleted channel");
  expect(await draw(<ChannelName id="1" />, unread)).toContain("your saved channel");
});

describe("the role buttons of a message", () => {
  const field = (roleId: string) => {
    const value = createMessage([{ type: "buttons", buttons: [{ kind: "role", label: "Events", roleId, style: "primary" }] }]);
    return <DesignField value={value} onChange={() => {}} variables={messageVariables({ serverName: "Server", streamerName: "Streamer" })} workflowButtons={[]} twitchRoleIds={[TWITCH_ROLE]} disabled={false} />;
  };

  test("say why the bot can't give their role", async () => {
    expect(await draw(field(ROLE), ready)).toContain(`The button "Events": It is above the bot's own role.`);
    expect(await draw(field("500000000000000042"), ready)).toContain(`The button "Events": Its role was deleted in Discord.`);
    expect(await draw(field(TWITCH_ROLE), ready)).toContain(`The button "Events": The bot gives that role for something on Twitch`);
  });

  test("aren't called broken while Discord doesn't answer", async () => {
    const html = await draw(field(ROLE), unread);
    expect(html).toContain("Discord didn't answer.");
    expect(html).not.toContain("deleted");
  });

  test("say nothing about Discord when there are none", async () => {
    const { message } = startMessage("rules", "https://twitch.tv/streamer");
    const html = await draw(<DesignField value={message} onChange={() => {}} variables={[]} workflowButtons={[]} twitchRoleIds={[TWITCH_ROLE]} disabled={false} />, unread);
    expect(html).not.toContain("Discord didn't answer.");
  });
});

test("the button says what it does to Discord, and why it can't yet", async () => {
  const card = (more: object) => (
    <PostCard status="draft" timed={false} url={null} moves={false} unsaved={false} blocked={null} pending={false} onPost={() => {}} {...more} />
  );
  expect(await draw(card({}), ready)).toContain("Post in Discord");
  expect(await draw(card({ unsaved: true }), ready)).toContain("Save and post");
  expect(await draw(card({}), ready)).toContain("Nobody sees it until you post it.");
  expect(await draw(card({ timed: true }), ready)).not.toContain("Nobody sees it");
  expect(await draw(card({ status: "posted", timed: true }), ready)).toContain("In Discord");
  expect(await draw(card({ status: "changed", unsaved: true }), ready)).toContain("Save and update");
  const partly = await draw(card({ status: "partly" }), ready);
  expect(partly).toContain("Post the rest</button>");
  expect(partly).not.toContain("Post in Discord");
  expect(await draw(card({ status: "partly", unsaved: true }), ready)).toContain("Save and post the rest");
  expect(await draw(card({ status: "posted", moves: true }), ready)).toContain("takes the old one away");
  const blocked = await draw(card({ blocked: "Pick a channel first." }), ready);
  expect(blocked).toContain("Can't post it yet. Pick a channel first.");
  expect(blocked).toMatch(/<button[^>]*disabled/);
});

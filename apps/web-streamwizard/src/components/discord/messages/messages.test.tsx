import { describe, expect, test } from "bun:test";
import { renderToReadableStream } from "react-dom/server";
import type { ComponentProps, ReactNode } from "react";
import { createMessage } from "@repo/discord-message";
import { ServerOptionsProvider } from "@/components/discord/parts/server-options";
import { messageVariables } from "@/lib/discord/messages/design";
import { startMessage } from "@/lib/discord/messages/starting-points";
import type { ServerOptions } from "@/lib/discord/picker-options";
import { ChannelName } from "@/components/discord/parts/names";
import { DesignField } from "./design-field";
import { PostBar } from "./post-bar";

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
    return <DesignField value={value} onChange={() => {}} variables={messageVariables({ serverName: "Server", streamerName: "Streamer" })} workflowButtons={[]} twitchRoleIds={[TWITCH_ROLE]} uploads={false} disabled={false} />;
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
    const { message } = startMessage("rules");
    const html = await draw(<DesignField value={message} onChange={() => {}} variables={[]} workflowButtons={[]} twitchRoleIds={[TWITCH_ROLE]} uploads={false} disabled={false} />, unread);
    expect(html).not.toContain("Discord didn't answer.");
  });
});

describe("the bar under a message", () => {
  const bar = ({ dirty = false, ...more }: Partial<ComponentProps<typeof PostBar>> & { dirty?: boolean }) =>
    draw(<PostBar form={{ dirty, pending: false, save() {}, reset() {}, post() {} }} status="draft" url={null} moves={false} blocked={null} {...more} />, ready);
  /** The label of the one filled button, and of the others. */
  const buttons = (html: string) => {
    const all = [...html.matchAll(/<button([^>]*)>([^<]*)<\/button>/g)].map(([, attributes = "", label = ""]) => ({ label, filled: attributes.includes("bg-primary") }));
    return { filled: all.filter(({ filled }) => filled).map(({ label }) => label), others: all.filter(({ filled }) => !filled).map(({ label }) => label) };
  };

  test("has one filled button: the one that changes Discord", async () => {
    expect(buttons(await bar({}))).toEqual({ filled: ["Post in Discord"], others: [] });
    expect(buttons(await bar({ dirty: true }))).toEqual({ filled: ["Post in Discord"], others: ["Discard", "Save for later"] });
    expect(buttons(await bar({ status: "changed", dirty: true }))).toEqual({ filled: ["Update in Discord"], others: ["Discard", "Save for later"] });
    expect(buttons(await bar({ status: "partly" }))).toEqual({ filled: ["Post the rest"], others: [] });
    expect(buttons(await bar({ status: "posted" }))).toEqual({ filled: [], others: ["Update in Discord"] });
  });

  test("saves first when the message goes out by itself", async () => {
    expect(buttons(await bar({ timed: true, dirty: true }))).toEqual({ filled: ["Save"], others: ["Discard", "Post in Discord"] });
  });

  test("says what Discord shows", async () => {
    expect(await bar({})).toContain("Nobody sees it until you post it.");
    expect(await bar({ timed: true })).not.toContain("Nobody sees it");
    expect(await bar({ status: "posted", timed: true })).toContain("In Discord");
    expect(await bar({ status: "posted", dirty: true })).toContain("Discord still shows the old one.");
    expect(await bar({ status: "posted", moves: true })).toContain("takes the old one away");
  });

  test("can be pressed when something is missing: that says what", async () => {
    expect(await bar({ blocked: "Pick a channel first." })).not.toContain('disabled=""');
  });
});

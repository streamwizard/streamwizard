import { describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import type { ServerOptions } from "@/lib/discord/picker-options";
import { PingPicker } from "@/components/discord/alerts/ping-picker";
import { ChannelPicker } from "./channel-picker";
import { RolePicker } from "./role-picker";
import { ServerOptionsProvider } from "./server-options";

const READY: ServerOptions = {
  status: "ready",
  channels: [
    { value: "1", label: "live", kind: "text" },
    { value: "2", label: "Lounge", kind: "voice" },
  ],
  roles: [{ value: "7", label: "Fans", notGiven: null, notGivenToMods: null, mentionable: true }],
};
const nothing = () => {};

/** What the page holds once Discord has answered. */
async function draw(options: ServerOptions, picker: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(<ServerOptionsProvider options={Promise.resolve(options)}>{picker}</ServerOptionsProvider>);
  await stream.allReady;
  return new Response(stream).text();
}

describe("a picker of channels or roles", () => {
  test("shows the name of what is saved, and can be opened", async () => {
    const html = await draw(READY, <ChannelPicker value="1" onChange={nothing} />);
    expect(html).toContain("live");
    expect(html).not.toMatch(/deleted|disabled=""/);
  });

  test("says so when what is saved is no longer in the server, or is of another kind", async () => {
    expect(await draw(READY, <ChannelPicker value="99" onChange={nothing} />)).toContain("This channel was deleted");
    expect(await draw(READY, <ChannelPicker value="2" onChange={nothing} />)).toContain("This channel was deleted");
    expect(await draw(READY, <RolePicker value="99" onChange={nothing} />)).toContain("This role was deleted");
    expect(await draw(READY, <PingPicker id="ping" value="99" onChange={nothing} />)).toContain("the alert pings nobody");
  });

  test("keeps what is saved and calls nothing deleted while Discord doesn't answer", async () => {
    const html = await draw({ status: "unread", text: "Discord didn't answer." }, <ChannelPicker value="1" onChange={nothing} />);
    expect(html).toContain("Your saved channel");
    expect(html).toContain("Discord didn&#x27;t answer.");
    expect(html).toContain('disabled=""');
    expect(html).not.toContain("deleted");
  });
});

test("who gets a ping is readable without Discord, unless it is a role", async () => {
  const saved = (value: string | null) => draw({ status: "unread", text: "Discord didn't answer." }, <PingPicker id="ping" value={value} onChange={nothing} />);
  expect(await saved(null)).toContain("Nobody");
  expect(await saved("everyone")).toContain("@everyone");
  expect(await saved("here")).toContain("@here");
  expect(await saved("7")).toContain("Your saved role");
});

test("nobody to ping is a choice, not an empty picker", async () => {
  const html = await draw(READY, <PingPicker id="ping" value={null} onChange={nothing} />);
  expect(html).toContain("Nobody");
  expect(html).not.toContain("deleted");
});

import { expect, test } from "bun:test";
import { renderToReadableStream } from "react-dom/server";
import type { ReactNode } from "react";
import { ServerOptionsProvider } from "@/components/discord/parts/server-options";
import type { MessageStatus } from "@/lib/discord/messages/design";
import type { ServerOptions } from "@/lib/discord/picker-options";
import { MessageRow } from "./message-row";

const GUILD = "500000000000000021";
const CHANNEL = "500000000000000031";
const options: ServerOptions = { status: "ready", channels: [{ value: CHANNEL, label: "#rules", kind: "text" }], roles: [] };

async function draw(node: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(<ServerOptionsProvider options={Promise.resolve(options)}>{node}</ServerOptionsProvider>);
  await stream.allReady;
  return new Response(stream).text();
}
const rowWith = (status: MessageStatus, more: object = {}) =>
  draw(<MessageRow guildId={GUILD} message={{ id: "1", name: "Links", status, channelId: CHANNEL, times: [], givesRole: false, ...more }} atLimit={false} />);

test("a message that is in Discord, whole or in part, can be taken out without deleting it here", async () => {
  for (const status of ["partly", "posted", "changed"] as const) {
    expect(await rowWith(status)).toContain('aria-label="Take out of Discord: Links"');
  }
  const draft = await rowWith("draft");
  expect(draft).not.toContain("Take out of Discord");
  expect(draft).toContain('aria-label="Delete Links"');
});

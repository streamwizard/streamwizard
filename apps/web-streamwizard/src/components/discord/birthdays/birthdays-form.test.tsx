import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { DEFAULT_BIRTHDAY } from "@repo/discord-message/birthday";
import { ServerOptionsProvider } from "@/components/discord/parts/server-options";
import { namesTheBirthday } from "@/lib/discord/birthdays/message";
import type { DiscordBirthdaysForm } from "@/schemas/discord/birthdays";
import { AskBirthdays } from "./ask-birthdays";
import { BirthdaysForm } from "./birthdays-form";

const router = { push() {}, replace() {}, refresh() {}, prefetch() {}, back() {}, forward() {} } as never;
const CHANNEL = "500000000000000031";
const SAVED: DiscordBirthdaysForm = { channelId: null, message: DEFAULT_BIRTHDAY, hour: 10, timeZone: null, ping: true, roleId: null, list: false, serverYears: false };

const form = (saved: Partial<DiscordBirthdaysForm> = {}) =>
  renderToStaticMarkup(
    <AppRouterContext.Provider value={router}>
      <ServerOptionsProvider options={{ status: "ready", channels: [{ value: CHANNEL, label: "#birthdays", kind: "text" }], roles: [] } as never}>
        <BirthdaysForm guildId="1" serverName="Cozy" serverIcon={null} saved={{ ...SAVED, ...saved }} isOn={false} switchesOn uploads={false} />
      </ServerOptionsProvider>
    </AppRouterContext.Provider>,
  );
const ask = (props: { count: number; messageId?: string; isFull?: boolean }) =>
  renderToStaticMarkup(
    <AppRouterContext.Provider value={router}>
      <AskBirthdays guildId="1" messageId={null} isFull={false} {...props} />
    </AppRouterContext.Provider>,
  );

test("our own message says whose birthday it is, where it pings them", () => {
  expect(namesTheBirthday(DEFAULT_BIRTHDAY, true)).toBe(true);
  expect(form()).toContain("They get a ping");
  expect(form({ ping: false })).toContain("Nobody gets a ping");
});

test("the time zone shows once there is one, and a role can be made until one is picked", () => {
  expect(form()).not.toContain("Time zone");
  expect(form({ timeZone: "Europe/Amsterdam" })).toContain("Time zone");
  expect(form()).toContain("Make a birthday role");
  expect(form({ roleId: "9" })).not.toContain("Make a birthday role");
});

test("says how many filled it in, and offers the message with the button once", () => {
  expect(ask({ count: 0 })).toContain("Nobody filled in their birthday yet.");
  expect(ask({ count: 23 })).toContain("23 members filled in their birthday.");
  expect(ask({ count: 1 })).toContain("Make a message with the button");
  expect(ask({ count: 1, messageId: "m1" })).toContain('href="/dashboard/discord/1/messages/m1"');
  expect(ask({ count: 1, isFull: true })).toContain("delete one first");
});

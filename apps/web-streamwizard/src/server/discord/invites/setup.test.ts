import { expect, test } from "bun:test";
import { createMessage } from "@repo/discord-message";
import { linkSetup } from "./setup";

const own = createMessage([{ type: "embed", title: "", description: "Hi {user}!", color: 0, fields: [], footer: "" }]);
const setup = (changed: object = {}, extras: { isGone: boolean }[] = []) =>
  linkSetup(extras, {
    settings: { welcome_enabled: true, welcome_channel_id: "5", welcome_message: own as never, ...changed },
    serverName: "Cozy",
    allowed: 10,
  });

test("shows the text everybody else gets, and counts only links that still work", () => {
  expect(setup({}, [{ isGone: false }, { isGone: true }])).toMatchObject({ usage: { used: 1, allowed: 10 }, normalText: "Hi {user}!", textNote: null });
});

test("says why nobody would see a text", () => {
  for (const off of [{ welcome_enabled: false }, { welcome_channel_id: null }]) expect(setup(off).textNote).toContain("is off");
  const onlyPicture = createMessage([{ type: "buttons", buttons: [{ kind: "link", label: "Site", url: "https://example.com" }] }]);
  expect(setup({ welcome_message: onlyPicture })).toMatchObject({ normalText: "", textNote: expect.stringContaining("no text block") });
});

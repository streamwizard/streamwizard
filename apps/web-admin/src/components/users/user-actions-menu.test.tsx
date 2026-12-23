import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();

const realNavigation = await import("next/navigation");
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
spyOn(await import("./grant-access"), "useGrantAccess").mockImplementation(() => () => {});
const { UserActionsMenu } = await import("./user-actions-menu");

/** The menu's items for a user whose ban state is `banned`. */
async function itemsFor(banned: boolean | null, hasDiscordSignIn = false): Promise<string[]> {
  await dom.render(
    <UserActionsMenu
      user={{ id: "u1", name: "ann", email: null, avatar_url: null }}
      isSelf={false}
      isAdmin={false}
      banned={banned}
      discordBanned={false}
      hasDiscord={false}
      hasDiscordSignIn={hasDiscordSignIn}
      hasTwitch={false}
    />,
  );
  await act(async () => {
    dom.button("Actions").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  return [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent ?? "");
}

afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("offers Ban or Lift ban, whichever applies", async () => {
  expect(await itemsFor(false)).toEqual(["Grant access", "Ban", "Make admin", "Delete account"]);
  await dom.unmount();
  expect(await itemsFor(true)).toEqual(["Grant access", "Lift ban", "Make admin", "Delete account"]);
});

test("offers neither when it isn't known whether they're banned", async () => {
  expect(await itemsFor(null)).toEqual(["Grant access", "Make admin", "Delete account"]);
});

test("offers Unlink Discord while a Discord account can still sign in, also without a link", async () => {
  expect(await itemsFor(false, true)).toEqual(["Grant access", "Ban", "Make admin", "Unlink Discord", "Delete account"]);
});

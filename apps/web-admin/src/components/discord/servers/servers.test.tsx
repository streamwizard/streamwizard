import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { toast } from "sonner";
import { installDom } from "@/lib/test-dom";
import type { StreamerServer } from "@/types/discord";

// Inviting somebody, withdrawing it, and the off switch of a server: which one
// each button is about, and that a refusal keeps the dialog open.

const dom = await installDom();
const refresh = mock();
const realNavigation = await import("next/navigation");
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => ({ refresh, push() {} }) }));

const toasts: string[] = [];
for (const kind of ["success", "warning", "error"] as const) {
  spyOn(toast, kind).mockImplementation((message) => toasts.push(`${kind}: ${message}`));
}

const calls: unknown[][] = [];
let refusal: string | null;
const answer = (name: string) => async (...args: unknown[]) => {
  calls.push([name, ...args]);
  return { error: refusal, warnings: [] };
};
const plans = await import("@/actions/users/subscriptions");
spyOn(plans, "grantSubscriptionAction").mockImplementation(answer("grant"));
spyOn(plans, "revokeSubscriptionAction").mockImplementation(answer("revoke"));
const servers = await import("@/actions/discord/servers");
spyOn(servers, "blockServerAction").mockImplementation(answer("block"));
spyOn(servers, "unblockServerAction").mockImplementation(answer("unblock"));
spyOn(await import("@/actions/users/search"), "searchUsersForPalette").mockImplementation(async (term) => ({
  data: term === "ann" ? [{ id: "u-ann", name: "ann_live", email: "ann@test.local" }] : [],
  error: null,
}));

const { InviteButton } = await import("./invite-dialog");
const { InvitedAccountMenu } = await import("./invited-account-menu");
const { ServerMenu } = await import("./server-menu");

const SERVER: StreamerServer = {
  guildId: "200000000000000002",
  name: "Ann's corner",
  iconUrl: null,
  owner: { userId: "u-ann", name: "ann_live", avatarUrl: null },
  state: "active",
  endReason: null,
  botIsIn: true,
  addedAt: "2026-12-01T00:00:00Z",
  endedAt: null,
  removedAt: null,
  block: null,
  problems: [],
};
const BLOCK = { reason: "spam", at: "2026-12-11T00:00:00Z", by: "staff" };

const press = (target: Element) =>
  act(async () => void target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
const items = () => [...document.querySelectorAll('[role="menuitem"]')];
async function openMenu(name: string): Promise<string[]> {
  await press(dom.button(`Actions for ${name}`));
  return items().map((item) => item.textContent ?? "");
}
async function choose(label: string) {
  await press(items().find((item) => item.textContent === label)!);
  // The menu gives focus back a tick after it closes.
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))));
}
/** Types like a person does, so React hears about it. */
const type = (field: Element, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

beforeEach(() => {
  refusal = null;
  calls.length = 0;
  toasts.length = 0;
  refresh.mockClear();
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.module("next/navigation", () => realNavigation);
  mock.restore();
  await dom.restore();
});

describe("Invite", () => {
  test("grants the bot's plan to the account that was found", async () => {
    await dom.render(<InviteButton invitedIds={[]} />);
    await dom.click("Invite");
    await type(document.querySelector('input[type="search"]')!, "ann");
    await dom.until(() => dom.text().includes("ann@test.local"));
    await act(async () => [...document.querySelectorAll("button")].find((one) => one.textContent?.startsWith("ann_live"))!.click());
    expect(dom.text()).not.toContain("invited already");
    await act(async () => void document.querySelector("form")!.requestSubmit());
    expect(calls).toEqual([["grant", "u-ann", "discord_bot_invite", "active", null, null]]);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  test("says so when the account is invited already", async () => {
    await dom.render(<InviteButton invitedIds={["u-ann"]} />);
    await dom.click("Invite");
    await type(document.querySelector('input[type="search"]')!, "ann");
    await dom.until(() => dom.text().includes("ann@test.local"));
    await act(async () => [...document.querySelectorAll("button")].find((one) => one.textContent?.startsWith("ann_live"))!.click());
    expect(dom.text()).toContain("invited already");
  });
});

describe("the menu of an invited account", () => {
  const menu = (invited: boolean, count = 2) => (
    <InvitedAccountMenu userId="u-ann" name="ann_live" subscriptionId="sub-1" invited={invited} servers={count} note="wave 1" />
  );

  test("withdraws that invite after a confirm that says what happens to their servers", async () => {
    await dom.render(menu(true));
    expect(await openMenu("ann_live")).toEqual(["Withdraw", "Open their plans"]);
    await choose("Withdraw");
    expect(dom.text()).toContain("their 2 servers");
    expect(calls).toEqual([]);
    await dom.click("Withdraw");
    expect(calls).toEqual([["revoke", "sub-1"]]);
    expect(dom.text()).not.toContain("their 2 servers");
  });

  test("an invite that is over can be given again to the same account, with the note it had", async () => {
    await dom.render(menu(false));
    expect(await openMenu("ann_live")).toEqual(["Invite again", "Open their plans"]);
    await choose("Invite again");
    await act(async () => void document.querySelector("form")!.requestSubmit());
    expect(calls).toEqual([["grant", "u-ann", "discord_bot_invite", "active", null, "wave 1"]]);
  });
});

describe("the menu of a server", () => {
  test("turns the bot off only with a reason, and keeps it when the save is refused", async () => {
    await dom.render(<ServerMenu server={SERVER} />);
    expect(await openMenu("Ann's corner")).toEqual(["Details", "Open the owner", "Turn off for this server"]);
    await choose("Turn off for this server");
    expect(dom.button("Turn off").disabled).toBe(true);

    await type(document.querySelector("textarea")!, "spam");
    refusal = "Couldn't turn the bot off there. Try again?";
    await dom.click("Turn off");
    expect(toasts).toEqual([`error: ${refusal}`]);
    expect(document.querySelector("textarea")?.value).toBe("spam");
    expect(refresh).not.toHaveBeenCalled();

    refusal = null;
    await dom.click("Turn off");
    expect(calls.at(-1)).toEqual(["block", { guildId: SERVER.guildId, reason: "spam" }]);
    expect(document.querySelector("textarea")).toBeNull();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  test("a server that is off can be allowed again, also when only its id is left", async () => {
    const gone: StreamerServer = { ...SERVER, name: null, owner: null, state: "off", botIsIn: false, addedAt: null, block: BLOCK };
    await dom.render(<ServerMenu server={gone} />);
    expect(await openMenu(`Server ${SERVER.guildId}`)).toEqual(["Details", "Allow again"]);
    await choose("Allow again");
    await dom.click("Allow again");
    expect(calls).toEqual([["unblock", { guildId: SERVER.guildId }]]);
  });

  test("while the bot is still in a server that is off, it can be asked to leave again with the same reason", async () => {
    await dom.render(<ServerMenu server={{ ...SERVER, state: "off", block: BLOCK }} />);
    expect(await openMenu("Ann's corner")).toContain("Have the bot leave");
    await choose("Have the bot leave");
    await dom.click("Turn off");
    expect(calls).toEqual([["block", { guildId: SERVER.guildId, reason: "spam" }]]);
  });

  test("the details name each problem, with the code to look it up by", async () => {
    const problems = [
      { feature: "live_role", code: "missing_permission", subjectId: "", detail: null, since: "2026-12-05T00:00:00Z" },
      { feature: "alerts", code: "channel_gone", subjectId: "1", detail: "The channel is gone.", since: "2026-12-05T00:00:00Z" },
    ];
    await dom.render(<ServerMenu server={{ ...SERVER, problems }} />);
    await openMenu("Ann's corner");
    await choose("Details");
    for (const text of ["2 problems", "Live role", "Missing permission", "missing_permission", "The channel is gone.", "channel_gone"]) expect(dom.text()).toContain(text);
  });
});

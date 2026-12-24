import { afterAll, afterEach, expect, test } from "bun:test";
import { act } from "react";
import { installDom } from "@/lib/test-dom";

// The pickers of @repo/ui, in the one place with a DOM to click them in.

const dom = await installDom();
const { MultiPicker, Picker } = await import("@repo/ui/components/discord/pickers");

afterEach(() => dom.unmount());
afterAll(() => dom.restore());

const MOD = { value: "1", label: "Moderator", color: "#00ff00" };
const VIP = { value: "2", label: "VIP" };
const BOSS = { value: "3", label: "Owner", disabledReason: "Above the bot's own role" };
const roles = [BOSS, MOD, VIP];

const input = () => document.querySelector("input")!;
const option = (label: string) => {
  const found = [...document.querySelectorAll('[role="option"]')].find((one) => one.textContent?.startsWith(label));
  if (!found) throw new Error(`no option "${label}" in: ${dom.text()}`);
  return found as HTMLElement;
};
const press = (element: HTMLElement) => act(async () => element.click());
const open = async () => {
  await act(async () => void input().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
  await dom.until(() => document.querySelector('[role="option"]') !== null);
};

test("a pick gives the id, and clearing gives null", async () => {
  const picked: (string | null)[] = [];
  await dom.render(<Picker options={roles} value={null} onChange={(id) => picked.push(id)} />);
  await open();
  await press(option("VIP"));
  expect(picked).toEqual(["2"]);

  await dom.render(<Picker options={roles} value="2" onChange={(id) => picked.push(id)} />);
  expect(input().value).toBe("VIP");
  await press(document.querySelector<HTMLElement>('[data-slot="combobox-clear"]')!);
  expect(picked).toEqual(["2", null]);
});

test("a role that can't be picked is listed with the reason, and a click on it does nothing", async () => {
  const picked: unknown[] = [];
  await dom.render(<Picker options={roles} value={null} onChange={(id) => picked.push(id)} />);
  await open();
  expect(option("Owner").textContent).toBe("OwnerAbove the bot's own role");
  expect(option("Owner").getAttribute("aria-disabled")).toBe("true");
  expect(option("Moderator").getAttribute("aria-disabled")).not.toBe("true");
  await press(option("Owner"));
  expect(picked).toEqual([]);
});

test("a saved id that is gone from Discord stays visible", async () => {
  await dom.render(<Picker options={roles} value="9" onChange={() => {}} />);
  expect(input().value).toBe("Unknown (9)");
  await dom.render(<Picker options={roles} value="9" onChange={() => {}} missingText="Hidden or deleted" />);
  expect(input().value).toBe("Hidden or deleted (9)");
});

test("in a list, one that is gone or can't be picked any more can still be taken off", async () => {
  const changes: string[][] = [];
  await dom.render(<MultiPicker options={roles} value={["1", "3", "9"]} onChange={(ids) => changes.push(ids)} />);
  const chips = [...document.querySelectorAll('[data-slot="combobox-chip"]')];
  expect(chips.map((chip) => chip.textContent)).toEqual(["Moderator", "Owner", "Unknown (9)"]);

  await press(chips[2]!.querySelector("button")!);
  await press(chips[1]!.querySelector("button")!);
  expect(changes).toEqual([
    ["1", "3"],
    ["1", "9"],
  ]);
});

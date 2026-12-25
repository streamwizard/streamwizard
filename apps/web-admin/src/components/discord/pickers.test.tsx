import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { installDom } from "@/lib/test-dom";

// The pickers of @repo/ui, in the one place with a DOM to click them in.

const dom = await installDom();
const { MultiPicker, Picker } = await import("@repo/ui/components/discord/pickers");
const { CommandDialog, CommandInput, Dialog, DialogContent, DialogTitle } = await import("@repo/ui");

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
/** One key in the input. False when its usual effect was taken away, like sending the form. */
const key = async (name: string) => {
  let goesOn = true;
  await act(async () => void (goesOn = input().dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }))));
  return goesOn;
};
const isOpen = () => input().getAttribute("aria-expanded") === "true";
const type = async (text: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), text);
    // The list only opens for something a person typed.
    input().dispatchEvent(Object.assign(new Event("input", { bubbles: true }), { inputType: "insertText" }));
  });
  await dom.until(() => isOpen() && document.querySelector('[data-slot="combobox-list"]') !== null);
};
const open = async () => {
  await key("ArrowDown");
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

describe("without a mouse", () => {
  const picked: (string | null)[] = [];
  const picker = (value: string | null) => <Picker options={roles} value={value} onChange={(id) => picked.push(id)} />;
  beforeEach(() => void picked.splice(0));

  test("typing a name and Enter picks it", async () => {
    await dom.render(picker(null));
    await type("vi");
    expect(await key("Enter")).toBe(false);
    expect(picked).toEqual(["2"]);
    expect(isOpen()).toBe(false);
  });

  test("Enter on a name nobody has, or that can't be picked, leaves the list open", async () => {
    await dom.render(picker(null));
    for (const text of ["nope", "owner"]) {
      await type(text);
      expect(await key("Enter")).toBe(false);
      expect(isOpen()).toBe(true);
    }
    expect(dom.text()).toContain("Above the bot's own role");
    expect(picked).toEqual([]);
  });

  test("Enter picks what stands first, also when its category came up for it", async () => {
    const channels = [
      { value: "1", label: "#my-clips", group: "Text" },
      { value: "2", label: "#clips", group: "Media" },
    ];
    await dom.render(<Picker options={channels} value={null} onChange={(id) => picked.push(id)} />);
    await type("clip");
    await type("clips");
    expect([...document.querySelectorAll('[role="option"]')].map((one) => one.textContent)).toEqual(["#clips", "#my-clips"]);
    await key("Enter");
    expect(picked).toEqual(["2"]);
  });

  test("in a dialog Escape closes the list and leaves the dialog", async () => {
    const closed: boolean[] = [];
    await dom.render(
      <Dialog open onOpenChange={(open) => closed.push(!open)}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>New</DialogTitle>
          {picker("2")}
        </DialogContent>
      </Dialog>,
    );
    await dom.until(() => document.querySelector("input") !== null);
    await open();
    await key("Escape");
    await dom.until(() => !isOpen() && document.querySelector('[role="option"]') === null);
    expect(closed).toEqual([]);
    await key("Escape");
    expect(closed).toEqual([true]);
  });

  test("a dialog that is a search itself still closes with Escape", async () => {
    const closed: boolean[] = [];
    await dom.render(
      <CommandDialog open onOpenChange={(open) => closed.push(!open)}>
        <CommandInput />
      </CommandDialog>,
    );
    await dom.until(() => document.querySelector("input") !== null);
    await key("Escape");
    expect(closed).toEqual([true]);
  });

  test("Escape closes the list, and on a closed one takes nothing off", async () => {
    await dom.render(picker("2"));
    await open();
    await key("Escape");
    await dom.until(() => !isOpen() && document.querySelector('[role="option"]') === null);
    await key("Escape");
    expect(picked).toEqual([]);
    expect(input().value).toBe("VIP");

    await dom.unmount();
    const changes: string[][] = [];
    await dom.render(<MultiPicker options={roles} value={["1", "2"]} onChange={(ids) => changes.push(ids)} />);
    await key("Escape");
    expect(changes).toEqual([]);
  });

  test("the X has a name and a place in the Tab order", async () => {
    await dom.render(picker("2"));
    expect(dom.button("Clear").tabIndex).toBe(0);
    await dom.click("Clear");
    expect(picked).toEqual([null]);
  });
});

test("what somebody types stays when the page draws again", async () => {
  const again = () => roles.map((role) => ({ ...role }));
  for (const picker of [
    () => <Picker options={again()} value="2" onChange={() => {}} />,
    () => <MultiPicker options={again()} value={["2"]} onChange={() => {}} />,
  ]) {
    await dom.render(picker());
    await type("mod");
    await dom.render(picker());
    expect(input().value).toBe("mod");
    await dom.unmount();
  }
});

test("an emptied field shows its name again when the value stays, like a time zone", async () => {
  await dom.render(<Picker options={roles} value="2" onChange={() => {}} />);
  await act(async () => input().focus());
  await dom.click("Clear");
  expect(input().value).toBe("");
  await act(async () => input().blur());
  expect(input().value).toBe("VIP");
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
  await dom.render(<Picker options={roles} value="9" onChange={() => {}} missingText="Deleted role" />);
  expect(input().value).toBe("Deleted role");
});

test("in a list, one that is gone or can't be picked any more can still be taken off", async () => {
  const changes: string[][] = [];
  await dom.render(<MultiPicker options={roles} value={["1", "3", "9"]} onChange={(ids) => changes.push(ids)} />);
  const chips = [...document.querySelectorAll('[data-slot="combobox-chip"]')];
  expect(chips.map((chip) => chip.textContent)).toEqual(["Moderator", "Owner", "Unknown (9)"]);

  expect(chips.map((chip) => chip.querySelector("button")?.getAttribute("aria-label"))).toEqual(["Take off Moderator", "Take off Owner", "Take off Unknown (9)"]);
  await press(chips[2]!.querySelector("button")!);
  await press(chips[1]!.querySelector("button")!);
  expect(changes).toEqual([
    ["1", "3"],
    ["1", "9"],
  ]);
});

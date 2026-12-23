import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { act, type ReactNode } from "react";
import { toast } from "sonner";
import { REQUEST_FAILURE_MESSAGES } from "@/lib/actions/request-failure";
import { installDom } from "@/lib/test-dom";

// What the Discord pages keep and undo when the request behind a button never
// gets an answer.

const dom = await installDom();
const refresh = mock();
const realNavigation = await import("next/navigation");
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => ({ refresh, push() {} }) }));

const toasts: string[] = [];
for (const kind of ["success", "error"] as const) {
  spyOn(toast, kind).mockImplementation((message) => toasts.push(String(message)));
}
const noAnswer = () => Promise.reject(new TypeError("Failed to fetch"));
spyOn(await import("@/actions/discord/announcements"), "deleteAnnouncementAction").mockImplementation(noAnswer);
spyOn(await import("@/actions/discord/messages"), "deleteBuiltMessageAction").mockImplementation(noAnswer);
spyOn(await import("@/actions/discord/ticket-tags"), "reorderTicketTagsAction").mockImplementation(noAnswer);
const { DeleteAnnouncementButton } = await import("./announcements/announcement-delete");
const { DeleteBuiltMessageButton } = await import("./messages/built-message-delete");
const { TicketTagsManager } = await import("./tickets/settings/ticket-tags-manager");
const { TicketOptionsManager } = await import("./tickets/settings/ticket-options-manager");
const { TicketCategorySave, useCategorySavePart } = await import("./tickets/settings/ticket-category-save");

beforeEach(() => {
  toasts.length = 0;
  refresh.mockClear();
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.module("next/navigation", () => realNavigation);
  mock.restore();
  await dom.restore();
});

describe("a delete", () => {
  const calls: (boolean | "deleted")[] = [];
  const shared = { id: "a", onDeleting: (running: boolean) => calls.push(running), onDeleted: () => calls.push("deleted") };

  // The editor stops saving while a delete runs.
  test.each<[string, ReactNode]>([
    ["announcement", <DeleteAnnouncementButton key="a" {...shared} title="News" posted={false} />],
    ["message", <DeleteBuiltMessageButton key="b" {...shared} name="News" published={false} />],
  ])("of an %s says it is over, so the editor saves again", async (_, button) => {
    calls.length = 0;
    await dom.render(button);
    await dom.click("Delete News");
    await dom.click("Delete");
    expect(calls).toEqual([true, false]);
    expect(toasts).toEqual([REQUEST_FAILURE_MESSAGES.unreachable]);
  });
});

describe("a new order", () => {
  const press = (target: Element) =>
    act(async () => void target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  const moveDown = async (name: string) => {
    await press(dom.button(`Actions for ${name}`));
    await press([...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent === "Move down")!);
    // The menu gives focus back a tick after it closes.
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))));
  };
  const tag = (name: string) => ({ id: name, name, content: "", triggerKeywords: [], autoReply: false });
  const option = (name: string) => ({ id: name, slug: name, name, description: "", emoji: null, archived: false });

  test.each<[string, ReactNode]>([
    ["tags", <TicketTagsManager key="a" items={[tag("one"), tag("two")]} nameMax={32} contentMax={2000} keywordsMax={10} />],
    [
      "products",
      <TicketOptionsManager
        key="b"
        kind="product"
        title="Products"
        description=""
        items={[option("one"), option("two")]}
        limit={25}
        nameMax={80}
        descriptionMax={100}
        onCreate={noAnswer}
        onUpdate={noAnswer}
        onRemove={noAnswer}
        onRestore={noAnswer}
        onReorder={noAnswer}
      />,
    ],
  ])("of the %s goes back to the last saved one", async (_, manager) => {
    await dom.render(manager);
    await moveDown("one");
    expect(toasts).toEqual([REQUEST_FAILURE_MESSAGES.unreachable]);
    expect(dom.text().indexOf("one")).toBeLessThan(dom.text().indexOf("two"));
  });
});

test("saving a category: the parts that landed are named and shown fresh when a later one gets no answer", async () => {
  const saves = { Form: async () => ({ error: null }), "Opening message": noAnswer };
  function Part({ label }: { label: keyof typeof saves }) {
    useCategorySavePart({ label, dirty: true, save: saves[label], reset() {}, saved: `${label} saved.` });
    return null;
  }
  await dom.render(
    <TicketCategorySave>
      <Part label="Form" />
      <Part label="Opening message" />
    </TicketCategorySave>,
  );
  await dom.click("Save changes");
  expect(toasts).toEqual([REQUEST_FAILURE_MESSAGES.unreachable, "Form saved."]);
  expect(refresh).toHaveBeenCalledTimes(1);
});

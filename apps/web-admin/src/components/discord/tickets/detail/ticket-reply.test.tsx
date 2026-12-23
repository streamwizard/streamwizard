import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { REQUEST_FAILURE_MESSAGES } from "@/lib/actions/request-failure";
import { SIGN_IN_PROBLEMS } from "@/lib/auth/sign-in-problem";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
let answer: () => Promise<{ error: string | null }>;
spyOn(await import("@/actions/discord/tickets"), "sendTicketReply").mockImplementation(() => answer());
const { toast } = await import("sonner");
const shown: unknown[] = [];
spyOn(toast, "error").mockImplementation((text) => shown.push(text));
const { TicketReply } = await import("./ticket-reply");

const box = () => document.querySelector("textarea")!;
/** Types a reply through its tag, which needs no keyboard. */
async function write() {
  await dom.render(<TicketReply ticketNumber={7} tags={[{ name: "hello", content: "Hi, we're on it." }]} />);
  const select = document.querySelector("select")!;
  await act(async () => {
    select.value = "hello";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(box().value).toBe("Hi, we're on it.");
}

beforeEach(() => {
  shown.length = 0;
});
afterEach(dom.unmount);
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test.each([
  ["signed out", new Error(SIGN_IN_PROBLEMS["signed-out"].message), SIGN_IN_PROBLEMS["signed-out"].message],
  ["no connection", new TypeError("Failed to fetch"), REQUEST_FAILURE_MESSAGES.unreachable],
])("%s while sending: the reply stays in the box, with the reason", async (_, error, message) => {
  answer = () => Promise.reject(error);
  await write();
  await dom.click("Send");
  expect(box().value).toBe("Hi, we're on it.");
  expect(dom.button("Send").disabled).toBe(false);
  expect(shown).toEqual([message]);
});

test("a sent reply empties the box", async () => {
  answer = async () => ({ error: null });
  await write();
  await dom.click("Send");
  expect(box().value).toBe("");
});

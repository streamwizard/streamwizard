import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ViewerChoice } from "@/server/discord/viewer-link/viewer-link";
import { ChoicePanel } from "./choice-panel";
import { ConnectPanel } from "./connect-panel";
import { DisconnectPanel } from "./disconnect-panel";
import { ConfirmDisconnectPanel } from "./done-panels";
import { viewerResult } from "./results";

const title = (html: string) => /<h1[^>]*>(.*?)<\/h1>/.exec(html)?.[1];

describe("the first page", () => {
  test("says what we read, save and show, and how to undo it, before the button to Discord", () => {
    const html = renderToStaticMarkup(<ConnectPanel result={undefined} />);
    const button = html.indexOf('href="/auth/link/discord/viewer-link"');
    for (const said of ["What we read", "What we save", "Who sees it", "How to undo it", 'href="/privacy-policy"']) {
      expect(html.indexOf(said)).toBeGreaterThan(0);
      expect(html.indexOf(said)).toBeLessThan(button);
    }
  });

  test("explains how to add Twitch at Discord to who has none there, with a way to try again", () => {
    const html = renderToStaticMarkup(<ConnectPanel result="no_twitch" />);
    expect(html).toContain("<ol");
    expect(html).toContain("Try again");
    expect(html).toContain('href="/auth/link/discord/viewer-link"');
  });

  test("a code in the address that isn't ours is the page itself", () => {
    for (const code of ["nonsense", "constructor", "__proto__", "", ["cancelled", "expired"], "disconnected"]) expect(viewerResult("link", code)).toBeNull();
    expect(title(renderToStaticMarkup(<ConnectPanel result="nonsense" />))).toBe("Connect Twitch to your Discord");
    expect(title(renderToStaticMarkup(<DisconnectPanel result="no_twitch" />))).toBe("Disconnect Twitch from your Discord");
  });
});

describe("picking an account", () => {
  const koala = { id: "1001", name: "Koala" };
  const panda = { id: "1002", name: "Panda" };
  const render = (choice: ViewerChoice) => renderToStaticMarkup(<ChoicePanel {...choice} />);

  test("offers every account, says what happens to the others, and picks none by itself", () => {
    const html = render({ accounts: [{ ...koala, connected: null }, { ...panda, connected: "elsewhere" }], current: null });
    expect(html.match(/type="radio"/g)).toHaveLength(2);
    expect(html).toContain("another Discord account");
    expect(html).not.toContain("checked=");
  });

  test.each<[string, ViewerChoice, string[]]>([
    ["Switch to Koala?", { accounts: [{ ...koala, connected: null }], current: panda }, ["connected to Panda now"]],
    ["Move Koala to this Discord account?", { accounts: [{ ...koala, connected: "elsewhere" }], current: null }, ["another Discord account"]],
    ["Switch to Koala?", { accounts: [{ ...koala, connected: "elsewhere" }], current: panda }, ["connected to Panda now", "another Discord account"]],
    ["Connect Koala?", { accounts: [{ ...koala, connected: null }], current: null }, []],
    ["Connect Koala?", { accounts: [{ ...koala, connected: "now" }], current: koala }, []],
  ])("asks one question about one account: %s", (question, choice, said) => {
    const html = render(choice);
    expect(title(html)).toBe(question);
    for (const text of said) expect(html).toContain(text);
    expect(html).toContain('type="hidden" name="twitchUserId" value="1001"');
  });
});

test("the disconnect button sends the account that its page names", () => {
  const html = renderToStaticMarkup(<ConfirmDisconnectPanel id="1001" name="Koala" />);
  expect(title(html)).toBe("Disconnect Koala?");
  expect(html).toMatch(/<input[^>]*type="hidden"[^>]*name="twitchUserId"[^>]*value="1001"/);
});

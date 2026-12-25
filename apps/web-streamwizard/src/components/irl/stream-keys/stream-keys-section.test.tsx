import { expect, test } from "bun:test";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StreamKeysSection } from "./stream-keys-section";

const KEY = {
  id: "k",
  user_id: "u",
  label: "phone",
  is_active: true,
  stream_key_prefix: "abcd1234",
  created_at: "2027-01-01T00:00:00Z",
  last_used_at: null,
};
const PASSPHRASE = "correct-horse-battery";

function render(props: Partial<ComponentProps<typeof StreamKeysSection>> = {}): string {
  return renderToStaticMarkup(
    <StreamKeysSection initialKeys={[KEY]} initialPassphrases={{}} ingestHost="host.invalid" {...props} />,
  );
}

const buttons = (html: string) => html.match(/<button[^>]*>[^]*?<\/button>/g) ?? [];
const asking = (all: string[]) => all.filter((button) => button.includes('aria-haspopup="dialog"')).map(nameOf);
const nameOf = (button: string) => button.match(/aria-label="([^"]+)"/)?.[1] ?? button.replace(/<[^>]*>/g, "");

test("every button of a key has a name, and the ones that end something ask first", () => {
  const all = buttons(render({ initialPassphrases: { k: PASSPHRASE } }));
  const names = all.map(nameOf);
  expect(names).toEqual([
    "Copy SRT URL",
    "Copy SRTLA URL",
    "App has only one field?",
    "Rotate",
    "Delete",
    "Show passphrase",
    "Copy passphrase",
    "Generate",
    "Save",
    "Turn off",
    "Where does it go in my app?",
    "Larix",
    "IRL Pro",
    "Moblin",
    "BELABOX",
  ]);
  expect(asking(all)).toEqual(["Rotate", "Delete", "Save", "Turn off"]);
  // Turning the passphrase on ends a running stream as well.
  expect(asking(buttons(render()))).toEqual(["Rotate", "Delete", "Save"]);
});

test("every field has a label", () => {
  const html = render();
  const fields = [...html.matchAll(/<input[^>]*\bid="([^"]+)"/g)].map((match) => match[1]!);
  expect(fields).toEqual(["srt-url", "srtla-url", "stream-key-k", "srt-passphrase-k"]);
  for (const id of fields) expect(html).toContain(`for="${id}"`);
});

test("a key that was made before shows its first characters and why there is no more", () => {
  const html = render();
  expect(html).toContain('value="abcd1234…"');
  expect(html).toContain("only a fingerprint of it");
  expect(buttons(html).map(nameOf)).not.toContain("Copy stream key");
});

test("without a server it says so, with no address and no steps to fill one in", () => {
  const html = render({ ingestHost: null });
  expect(html).toContain("Stream server not set up yet");
  expect(html).not.toContain("srt://");
  expect(html).not.toContain("Set up your app");
});

test("a passphrase that is on shows as on, masked", () => {
  const html = render({ initialPassphrases: { k: PASSPHRASE } });
  expect(html).toContain("On</span>");
  expect(html).toContain("[-webkit-text-security:disc]");
  expect(html).not.toContain("Recommended.");
});

test("a passphrase that couldn't be read doesn't show as off", () => {
  const html = render({ initialPassphrases: null });
  expect(html).toContain("load the SRT passphrase");
  expect(html).not.toContain("Off</span>");
});

test("a key that is turned off says so, with a way back and nothing that suggests it works", () => {
  const html = render({ initialKeys: [{ ...KEY, is_active: false }] });
  expect(html).toContain("Turned off");
  expect(html).toContain('href="/contact"');
  expect(html).toContain("no app can connect with it");
  expect(html).not.toContain("keeps working");
  // A new key would be turned off as well.
  expect(buttons(html).map(nameOf)).not.toContain("Rotate");
});

test("without a key it asks for a name, and a plan that may only look can't make one", () => {
  expect(render({ initialKeys: [] })).toContain("No stream key yet");
  const create = buttons(render({ initialKeys: [], canInteract: false })).find((button) => button.includes("Create key"));
  expect(create).toMatch(/\sdisabled=""/);
});

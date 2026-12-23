import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { IngestKeysSection } from "./ingest-keys-section";

const KEY = { id: "k", label: "phone", is_active: true, stream_key_prefix: "abcd", last_used_at: null };

function buttons(): string[] {
  const html = renderToStaticMarkup(<IngestKeysSection initialKeys={[KEY as never]} ingestHost="host.invalid" />);
  return html.match(/<button[^>]*>/g) ?? [];
}

test("every icon button on the keys page has a name", () => {
  const names = buttons().map((button) => button.match(/aria-label="([^"]+)"/)?.[1]);
  expect(names).toEqual(["Copy SRT URL", "Copy SRTLA URL", "Copy Stream ID", "Rotate key", "Delete key"]);
});

test("replacing a key asks first, like deleting one", () => {
  for (const name of ["Rotate key", "Delete key"]) {
    const button = buttons().find((tag) => tag.includes(`aria-label="${name}"`));
    expect(button).toContain('aria-haspopup="dialog"');
  }
});

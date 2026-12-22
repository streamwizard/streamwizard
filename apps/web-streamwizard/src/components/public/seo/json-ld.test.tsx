import { afterAll, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

const real = { ...(await import("next/headers")) };
mock.module("next/headers", () => ({ ...real, headers: async () => new Headers({ "x-nonce": "n0nce" }) }));
afterAll(() => void mock.module("next/headers", () => real));
const { JsonLd } = await import("./json-ld");

test("a name can't close the script tag, and reads back as it was typed", async () => {
  const name = '</script><script>alert("x")</script> & "Sam"';
  const html = renderToStaticMarkup(await JsonLd({ schema: { "@type": "Person", name } }));
  expect(html.match(/<\/script>/g)).toHaveLength(1);
  const [, json] = html.match(/^<script type="application\/ld\+json" nonce="n0nce">(.*)<\/script>$/) ?? [];
  expect(JSON.parse(json!)).toEqual({ "@type": "Person", name });
});

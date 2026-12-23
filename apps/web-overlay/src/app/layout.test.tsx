import { expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import * as envModule from "@/lib/env";

const font = () => ({ variable: "font" });
// next/font only exists inside a Next build.
mock.module("next/font/google", () => ({ Geist: font, Geist_Mono: font }));
mock.module("@/lib/env", () => ({ ...envModule, env: { NEXT_PUBLIC_WS_SERVER_URL: "wss://events.example.test" } }));

const { default: RootLayout } = await import("./layout");

test("addresses on the page and in the widgets on it resolve from the origin", () => {
  const html = renderToStaticMarkup(<RootLayout>overlay</RootLayout>);
  const head = html.slice(html.indexOf("<head>"), html.indexOf("</head>"));
  expect(head).toContain('<base href="/"/>');
});

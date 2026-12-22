import { describe, expect, test } from "bun:test";
import { leavingLink } from "./leaving-link";

const HERE = "https://app.example/dashboard/workflows/1";
const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
const link = (path: string) => ({ href: new URL(path, HERE).href, target: "", download: "" });

describe("leavingLink", () => {
  test("the back link, the sidebar and links in a step's settings leave the page", () => {
    expect(leavingLink(click, link("/dashboard/workflows"), HERE)).toBe("/dashboard/workflows");
    expect(leavingLink(click, link("/"), HERE)).toBe("/");
    expect(leavingLink(click, { ...link("/dashboard/vods?page=2#top"), target: "_self" }, HERE)).toBe("/dashboard/vods?page=2#top");
  });

  test("a click that opens a new tab or a download keeps the page", () => {
    const away = link("/dashboard/vods");
    expect(leavingLink({ ...click, ctrlKey: true }, away, HERE)).toBeNull();
    expect(leavingLink({ ...click, metaKey: true }, away, HERE)).toBeNull();
    expect(leavingLink({ ...click, shiftKey: true }, away, HERE)).toBeNull();
    expect(leavingLink({ ...click, button: 1 }, away, HERE)).toBeNull();
    expect(leavingLink(click, { ...away, target: "_blank" }, HERE)).toBeNull();
    expect(leavingLink(click, { ...away, download: "clip.mp4" }, HERE)).toBeNull();
  });

  test("a link on the same page, to another site or to nowhere isn't asked about", () => {
    expect(leavingLink(click, link("#"), HERE)).toBeNull();
    expect(leavingLink(click, link("https://www.twitch.tv/"), HERE)).toBeNull();
    expect(leavingLink(click, { ...link("/"), href: "mailto:help@app.example" }, HERE)).toBeNull();
    expect(leavingLink(click, { ...link("/"), href: "" }, HERE)).toBeNull();
  });
});

import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { buildLiveAlert } from "@repo/discord-message/alerts";
import { buildRecap } from "@repo/discord-message/recap";
import { exampleRecap, previewChannel } from "@/lib/discord/clips/examples";
import { ComponentsPreview, MessageText } from "./components-preview";

const channel = previewChannel("Koala");
const alert = {
  streamer: "Koala",
  url: channel.url,
  title: "Elden Ring",
  game: "Elden Ring",
  avatarUrl: "https://static-cdn.jtvnw.net/koala.png",
  text: "",
  previewUrl: "https://static-cdn.jtvnw.net/preview.jpg",
  previewVersion: 1,
  boxArtUrl: null,
};
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("ComponentsPreview", () => {
  test("shows everything a recap holds, with the clips folded in", () => {
    const recap = buildRecap({ ...exampleRecap(channel), text: "Thanks {streamer}!" });
    if (!recap) throw new Error("The example makes no recap");
    const html = renderToStaticMarkup(<ComponentsPreview payload={recap} />);
    for (const part of ["Thanks Koala!", "Recap of Koala", "3h 24m", "128", "He fell off again", "Chat called it", "Go to channel"]) expect(text(html)).toContain(part);
    // Discord's own signs are gone, what they mean isn't.
    expect(text(html)).not.toMatch(/###|\*\*/);
    expect(html).toContain("<details");
    expect(html).not.toContain("<details open");
  });

  test("shows the pictures of an alert, and the ping by the role's name", () => {
    const payload = buildLiveAlert(alert, "500000000000000041");
    const html = renderToStaticMarkup(<ComponentsPreview payload={payload} roleNames={{ "500000000000000041": "Stream fans" }} />);
    expect(html).toContain('src="https://static-cdn.jtvnw.net/koala.png"');
    expect(html).toContain("https://static-cdn.jtvnw.net/preview.jpg?t=1");
    expect(html).toContain("@Stream fans");
  });

  test("a title with stars in it looks as typed, also inside the streamer's own bold text", () => {
    const payload = buildLiveAlert({ ...alert, title: "*best* __run__ `x` [y](https://a.b)", text: "**Now: {title}**" }, null);
    const html = renderToStaticMarkup(<ComponentsPreview payload={payload} />);
    expect(text(html).match(/\*best\* __run__ `x` \[y\]/g)).toHaveLength(2);
    expect(html).not.toMatch(/<em>|<u>|<code/);
    expect(html).toContain("<strong");
  });

  test("a button with a link opens a new tab that can't reach back, any other does nothing", () => {
    const button = { type: 2 as const, label: "Press me" };
    const html = renderToStaticMarkup(
      <ComponentsPreview payload={{ components: [{ type: 1, components: [{ ...button, style: 5, url: channel.url }, { ...button, style: 1, custom_id: "x" }] }] }} />,
    );
    const links = html.match(/<a [^>]+>/g) ?? [];
    expect(links).toHaveLength(1);
    for (const part of [`href="${channel.url}"`, 'target="_blank"', "noopener"]) expect(links[0]).toContain(part);
    expect(html).not.toContain("<button");
    expect(text(html).match(/Press me/g)).toHaveLength(2);
  });
});

describe("MessageText", () => {
  const show = (message: string) => renderToStaticMarkup(<MessageText text={message} />);

  test("hides a backslash that keeps Discord from styling, and leaves the text", () => {
    expect(text(show("a\\*b\\_c"))).toContain("a*b_c");
  });

  test("shows markup as text", () => {
    expect(show("<img src=x onerror=alert(1)>")).not.toContain("<img");
  });
});

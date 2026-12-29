import { describe, expect, test } from "bun:test";
import { createMessage } from "./model";
import { planDiscordMessages, toApiEmbed } from "./plan";
import type { EmbedDraft, EmbedElement } from "./schema";
import { parseBuiltMessage } from "./schema";
import { uploadedPictures } from "./uploads";

const banner = (text: string, url?: string) => ({ type: "banner" as const, text, image: url ? { url } : null });
const embed = (patch: Partial<EmbedDraft> = {}): EmbedDraft => ({
  type: "embed", title: "Title", description: "Text", color: 0x9146ff, fields: [], footer: "", ...patch,
});

describe("planDiscordMessages", () => {
  test("keeps the order, gives banners their own message and groups embeds that follow each other", () => {
    const message = createMessage([banner("Welcome"), embed({ title: "a" }), embed({ title: "b" }), banner("Rules"), embed({ title: "c" })]);
    const planned = planDiscordMessages(message);
    expect(planned.map((p) => p.kind)).toEqual(["banner", "embeds", "banner", "embeds"]);
    expect(planned[1]).toMatchObject({ embeds: [{ title: "a" }, { title: "b" }] });
    expect(planned.flatMap((p) => (p.kind === "banner" ? [p.elementId] : p.elementIds))).toEqual(message.elements.map((el) => el.id));
  });

  test("starts a new message after 10 embeds", () => {
    const planned = planDiscordMessages(createMessage(Array.from({ length: 11 }, () => embed())));
    expect(planned.map((p) => (p.kind === "embeds" ? p.embeds.length : 0))).toEqual([10, 1]);
  });

  test("starts a new message before the combined text passes 6000 characters", () => {
    const big = embed({ description: "x".repeat(3500) });
    const planned = planDiscordMessages(createMessage([big, big]));
    expect(planned).toHaveLength(2);
  });

  test("banners carry their label as alt text and their image source", () => {
    const message = { ...createMessage([banner(" Welcome "), banner("Own", "https://cdn.example/own.png")]), themeId: "lofi-dusk" };
    const [themed, uploaded] = planDiscordMessages(message);
    expect(themed).toMatchObject({ kind: "banner", altText: "Welcome", source: { kind: "theme", theme: { id: "lofi-dusk" } } });
    expect(uploaded).toMatchObject({ source: { kind: "upload", url: "https://cdn.example/own.png" } });
  });

  test("an empty message plans nothing", () => {
    expect(planDiscordMessages(createMessage())).toEqual([]);
  });
});

test("a picture in an embed is only there when the bot has its address", () => {
  const message = createMessage([embed({ picture: "member" }), embed({ picture: "server" }), embed()]);
  const [planned] = planDiscordMessages(message, { member: "https://cdn.example/a.png" });
  expect(planned?.kind === "embeds" && planned.embeds.map(({ thumbnail }) => thumbnail)).toEqual([{ url: "https://cdn.example/a.png" }, undefined, undefined]);
});

test("a picture on a banner is one the bot looked up or an upload, which is checked like the background", () => {
  const own = { url: "https://cdn.example/logo.png" };
  const message = createMessage([
    { ...banner("a"), picture: "server" },
    { ...banner("b"), picture: "member" },
    { ...banner("c", "https://cdn.example/back.png"), picture: own },
  ]);
  const planned = planDiscordMessages(message, { server: "https://cdn.example/icon.png" });
  expect(planned.map((part) => part.kind === "banner" && part.portraitUrl)).toEqual(["https://cdn.example/icon.png", undefined, own.url]);
  expect(uploadedPictures(message).map(({ url }) => url)).toEqual(["https://cdn.example/back.png", own.url]);
  expect(parseBuiltMessage(JSON.parse(JSON.stringify(message)))).toEqual(message);
  expect(parseBuiltMessage({ ...message, elements: [{ ...message.elements[0], picture: { url: "http://cdn.example/a.png" } }] })).toBeNull();
});

test("toApiEmbed leaves out blank parts, which Discord would reject as empty strings", () => {
  const element = createMessage([embed({ title: " ", description: "Body", footer: "" })]).elements[0] as EmbedElement;
  expect(toApiEmbed(element)).toEqual({ description: "Body", color: 0x9146ff });

  const full = createMessage([embed({ footer: "f", fields: [{ name: "n", value: "v", inline: true }] })]).elements[0] as EmbedElement;
  expect(toApiEmbed(full)).toEqual({
    title: "Title", description: "Text", color: 0x9146ff, footer: { text: "f" }, fields: [{ name: "n", value: "v", inline: true }],
  });
});

test("every picture of an embed goes in its own place, and an upload needs nobody to look it up", () => {
  const upload = (name: string) => ({ url: `https://cdn.example/${name}.png` });
  const dressed = embed({
    author: { name: "Mods", picture: upload("author") },
    picture: upload("corner"),
    image: upload("large"),
    footer: "Bye",
    footerPicture: "server",
  });
  const message = createMessage([dressed]);
  expect(toApiEmbed(message.elements[0] as EmbedElement, { server: "https://cdn.example/server.png" })).toMatchObject({
    author: { name: "Mods", icon_url: "https://cdn.example/author.png" },
    thumbnail: upload("corner"),
    image: upload("large"),
    footer: { text: "Bye", icon_url: "https://cdn.example/server.png" },
  });
  expect(uploadedPictures(message).map(({ url }) => url)).toEqual(["author", "corner", "large"].map((name) => upload(name).url));
  // Discord refuses a picture without the words next to it.
  expect(toApiEmbed({ ...(message.elements[0] as EmbedElement), author: { name: " ", picture: upload("author") } })).not.toHaveProperty("author");
});

test("a field without a heading goes out with one nobody sees", () => {
  const { elements } = createMessage([embed({ fields: [{ name: " ", value: "v", inline: false }] })]);
  expect(toApiEmbed(elements[0] as EmbedElement).fields).toEqual([{ name: "\u200b", value: "v", inline: false }]);
});

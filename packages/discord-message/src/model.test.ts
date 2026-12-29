import { describe, expect, test } from "bun:test";
import {
  addElement,
  insertElement,
  addEmbedField,
  applyTheme,
  createMessage,
  bannersDiffer,
  copyToBanners,
  moveElement,
  removeElement,
  removeEmbedField,
  updateElement,
  updateEmbedField,
} from "./model";
import { DEFAULT_EMBED_COLOR, MESSAGE_PRESETS, MESSAGE_TEMPLATES } from "./presets";
import { DEFAULT_THEME_ID, builtMessageSchema, parseBuiltMessage, type BannerElement, type BuiltMessage, type EmbedDraft, type EmbedElement } from "./schema";
import { THEMES, bannerAltText, bannerWords, getTheme, resolveBannerSource } from "./themes";
import { validateMessage } from "./limits";
import { SERVER_VARIABLES, resolveMessage } from "./variables";

const banner = (text: string) => ({ type: "banner" as const, text, image: null });
const three = () => createMessage([banner("a"), banner("b"), banner("c")]);
const texts = (message: ReturnType<typeof three>) => message.elements.map((el) => (el as BannerElement).text);

describe("message edits", () => {
  test("createMessage gives every element its own id", () => {
    const ids = three().elements.map((el) => el.id);
    expect(new Set(ids).size).toBe(3);
  });

  test("addElement appends to the end", () => {
    expect(texts(addElement(three(), banner("d")))).toEqual(["a", "b", "c", "d"]);
  });

  test("removeElement drops only that element", () => {
    const message = three();
    expect(texts(removeElement(message, message.elements[1]!.id))).toEqual(["a", "c"]);
  });

  test("moveElement reorders both ways and ignores unknown ids", () => {
    const message = three();
    const [a, , c] = message.elements;
    expect(texts(moveElement(message, a!.id, c!.id))).toEqual(["b", "c", "a"]);
    expect(texts(moveElement(message, c!.id, a!.id))).toEqual(["c", "a", "b"]);
    expect(moveElement(message, "nope", a!.id)).toBe(message);
  });

  test("edits never mutate the input", () => {
    const message = three();
    const snapshot = structuredClone(message);
    updateElement<BannerElement>(message, message.elements[0]!.id, { text: "changed" });
    moveElement(message, message.elements[0]!.id, message.elements[2]!.id);
    applyTheme(message, "glitch-rgb");
    expect(message).toEqual(snapshot);
  });

  test("embed fields can be added, edited and removed", () => {
    let message = createMessage([MESSAGE_PRESETS[0]!.draft]);
    const embedId = message.elements[0]!.id;
    message = addEmbedField(message, embedId);
    const fieldId = (message.elements[0] as EmbedElement).fields[0]!.id;
    message = updateEmbedField(message, embedId, fieldId, { name: "Watch", value: "Twitch" });
    expect((message.elements[0] as EmbedElement).fields).toEqual([{ id: fieldId, name: "Watch", value: "Twitch", inline: true }]);
    message = removeEmbedField(message, embedId, fieldId);
    expect((message.elements[0] as EmbedElement).fields).toEqual([]);
  });
});

describe("themes", () => {
  test("applyTheme restyles every banner but the ones with a picture of their own", () => {
    let message = three();
    message = updateElement<BannerElement>(message, message.elements[0]!.id, { image: { url: "https://cdn.example/a.png" } });
    const themed = applyTheme(message, "lofi-dusk");
    const sources = themed.elements.map((el) => resolveBannerSource(el as BannerElement, themed));
    expect(sources).toEqual([
      { kind: "upload", url: "https://cdn.example/a.png" },
      { kind: "theme", theme: getTheme("lofi-dusk") },
      { kind: "theme", theme: getTheme("lofi-dusk") },
    ]);
  });

  test("the line of a text block follows the theme, until somebody picks a colour", () => {
    const colors = (message: BuiltMessage) => message.elements.map((el) => (el as EmbedElement).color);
    const block = MESSAGE_PRESETS[0]!.draft as EmbedDraft;
    const dusk = applyTheme(createMessage([block, { ...block, color: 0x123456 }]), "lofi-dusk");
    expect(colors(dusk)).toEqual([getTheme("lofi-dusk").accent, 0x123456]);
    expect(colors(applyTheme(addElement(dusk, block), DEFAULT_THEME_ID))).toEqual([DEFAULT_EMBED_COLOR, 0x123456, DEFAULT_EMBED_COLOR]);
  });

  test("words are written on a still picture, when that is asked for", () => {
    const [plain, drawn] = createMessage([banner("Rules"), { ...banner(" Rules "), drawText: true }]).elements as [BannerElement, BannerElement];
    const still = { themeId: "lofi-dusk" };
    expect(bannerWords(plain, still)).toBeNull();
    expect(bannerWords(drawn, still)).toEqual({ text: "Rules", lettering: getTheme("lofi-dusk").lettering });
    expect(bannerWords({ ...drawn, text: " " }, still)).toBeNull();
    // Our logo is only on our own picture, so on theirs the words don't make room for it.
    expect(bannerWords(drawn, { themeId: "streamwizard" })?.lettering.from).toBeGreaterThan(0.1);
    expect(bannerWords({ ...drawn, image: { url: "https://cdn.example/a.png" } }, { themeId: "streamwizard" })?.lettering.from).toBeUndefined();
    expect(bannerWords(drawn, { themeId: "lofi-rain" })).toBeNull();
    expect(bannerWords({ ...drawn, image: { url: "https://cdn.example/a.GIF?v=1" } }, still)).toBeNull();
    expect(bannerWords({ ...drawn, image: { url: "https://cdn.example/a.gif.png" } }, { themeId: "lofi-rain" })?.text).toBe("Rules");
  });

  test("a round picture can be on it too, with or without words", () => {
    const [plain] = createMessage([{ ...banner("Rules"), picture: "member" }]).elements as [BannerElement];
    const still = { themeId: "lofi-dusk" };
    expect(bannerWords(plain, still)).toMatchObject({ text: "", portrait: "member" });
    expect(bannerWords({ ...plain, drawText: true }, still)).toMatchObject({ text: "Rules", portrait: "member" });
    expect(bannerWords(plain, { themeId: "lofi-rain" })).toBeNull();
  });

  test("a banner's own style wins over the theme, and what isn't picked follows it", () => {
    const look = (style: BannerElement["style"], themeId = "classic", image: BannerElement["image"] = null) =>
      bannerWords({ id: "b", ...banner("Hi"), drawText: true, style, image }, { themeId })!.lettering;
    const colors = (style: BannerElement["style"], themeId?: string) => look(style, themeId).layers.map(({ color }) => color);
    for (const { id, lettering, animated } of THEMES) if (!animated) expect([id, look(undefined, id), look({}, id)]).toEqual([id, lettering, lettering]);

    expect(look({ font: "pixel" })).toEqual({ ...getTheme("classic").lettering, font: "pixel" });
    expect(colors({ color: 0x00ff }).at(-1)).toBe("#0000ff");
    expect(colors({ effect: "none" }, "anime-sunset")).toEqual(["#ffe08a"]);
    // Dark letters get a light line, light ones a dark line.
    expect(colors({ effect: "outline", color: 0 })[0]).toBe("#ffffff");
    expect(colors({ effect: "outline" })[0]).toBe("#111214");
    // Letters glow in their own colour, but black can't.
    expect(colors({ effect: "glow", color: 0x57f287 })[0]).toBe("#57f287");
    expect(colors({ effect: "glow", color: 0 })[0]).toBe("#ffffff");
    // The logo of our own theme stays free, whatever they pick.
    expect(look({ size: 80 }, "streamwizard").from).toBeGreaterThan(0.1);
    expect(look({ size: 80 }, "streamwizard", { url: "https://cdn.example/a.png" }).from).toBeUndefined();
  });

  test("own colours take the place of any picture, also one that moves", () => {
    const [plain] = createMessage([{ ...banner("Hi"), backdrop: { colors: [0x9146ff, 0] } }]).elements as [BannerElement];
    for (const themeId of ["lofi-rain", "streamwizard"]) {
      expect(resolveBannerSource(plain, { themeId })).toEqual({ kind: "colors" });
      expect(bannerWords(plain, { themeId })).toMatchObject({ text: "", backdrop: { colors: [0x9146ff, 0] } });
      expect(bannerWords(plain, { themeId })!.lettering.from).toBeUndefined();
    }
    // Darker works on a still picture, and nothing to darken leaves the file alone.
    expect(bannerWords({ ...plain, backdrop: { dim: 40 } }, { themeId: "classic" })?.backdrop).toEqual({ dim: 40 });
    expect(bannerWords({ ...plain, backdrop: { dim: 0 } }, { themeId: "classic" })).toBeNull();
    expect(bannerWords({ ...plain, backdrop: { dim: 40 } }, { themeId: "lofi-rain" })).toBeNull();
  });

  test("a tall banner is always drawn, except on a picture that moves", () => {
    const [plain] = createMessage([{ ...banner(""), tall: true }]).elements as [BannerElement];
    expect(bannerWords(plain, { themeId: "streamwizard" })).toMatchObject({ text: "", tall: true });
    expect(bannerWords(plain, { themeId: "streamwizard" })!.lettering.from).toBeUndefined();
    expect(bannerWords(plain, { themeId: "lofi-rain" })).toBeNull();
  });

  test("a second line is drawn, described and filled in like the first", () => {
    const message = createMessage([{ ...banner("Hi"), subtitle: "In [server.name]", drawText: true }]);
    const [filled] = resolveMessage(message, { "server.name": "Tavern" }).elements as [BannerElement];
    expect(filled.subtitle).toBe("In Tavern");
    expect(bannerWords(filled, message)).toMatchObject({ text: "Hi", subtitle: "In Tavern" });
    expect(bannerWords({ ...filled, text: "" }, message)).toMatchObject({ text: "In Tavern" });
    expect(bannerAltText(filled)).toBe("Hi. In Tavern");
    expect(validateMessage(message, { allowedVariables: [] })).toMatchObject([{ code: "unknown_variable" }]);
  });

  test("a stored look outside of what the menus offer is refused", () => {
    const stored = (patch: object) => parseBuiltMessage({ version: 1, themeId: "classic", elements: [{ id: "b", type: "banner", text: "", image: null, ...patch }] });
    expect(stored({ style: { size: 150 }, frame: { size: 60, shape: "square" }, backdrop: { colors: [1, 2], dim: 80 } })).not.toBeNull();
    // Saved before the dark panel was taken out.
    expect(stored({ backdrop: { dim: 20, panel: 60 } })).toMatchObject({ elements: [{ backdrop: { dim: 20 } }] });
    for (const patch of [{ style: { size: 500 } }, { frame: { size: 10 } }, { backdrop: { colors: [] } }, { backdrop: { colors: [1, 2, 3] } }, { backdrop: { dim: 100 } }]) {
      expect(stored(patch)).toBeNull();
    }
  });

  test("one banner's style can go on all of them, and a theme leaves it alone", () => {
    const message = createMessage([{ ...banner("a"), style: { font: "pixel", size: 80 } }, banner("b"), MESSAGE_PRESETS[0]!.draft]);
    const [first, second, block] = message.elements as [BannerElement, BannerElement, EmbedElement];
    expect(bannersDiffer(message, first, ["style"])).toBe(true);
    const all = copyToBanners(message, first, ["style"]);
    expect(all.elements).toEqual([first, { ...second, style: first.style }, block]);
    expect(bannersDiffer(all, { ...first, style: { size: 80, font: "pixel", color: undefined } }, ["style"])).toBe(false);
    expect(bannersDiffer(all, { ...first, backdrop: { dim: 20 } }, ["image", "backdrop"])).toBe(true);
    expect((applyTheme(all, "lofi-dusk").elements[1] as BannerElement).style).toEqual(first.style);
    expect(parseBuiltMessage(JSON.parse(JSON.stringify(all)))).toEqual(all);
  });

  test("an element goes where it was asked to, and back where it was", () => {
    const message = three();
    const [first, second, third] = message.elements;
    const added = addElement(message, banner("New"), 1);
    expect(added.elements.map((el) => (el as BannerElement).text)[1]).toBe("New");
    expect(added.elements).toHaveLength(4);
    expect(insertElement(removeElement(message, second!.id), second!, 1).elements).toEqual([first!, second!, third!]);
    expect(insertElement(createMessage(), second!, 1).elements).toEqual([second!]);
  });

  test("a banner's own upload wins over the theme", () => {
    const message = three();
    const withUpload = { ...(message.elements[0] as BannerElement), image: { url: "https://cdn.example/a.png" } };
    expect(resolveBannerSource(withUpload, message)).toEqual({ kind: "upload", url: "https://cdn.example/a.png" });
  });

  test("an unknown theme falls back to the default", () => {
    expect(getTheme("gone").id).toBe(DEFAULT_THEME_ID);
  });

  test("theme ids are unique and animated themes are gifs", () => {
    expect(new Set(THEMES.map((t) => t.id)).size).toBe(THEMES.length);
    for (const t of THEMES) expect(t.file.endsWith(t.animated ? ".gif" : ".jpg")).toBe(true);
  });

  test("every theme file exists", async () => {
    for (const t of THEMES) {
      const file = Bun.file(new URL(`../assets/themes/${t.file}`, import.meta.url));
      expect(await file.exists()).toBe(true);
    }
  });
});

describe("stored shape", () => {
  test("every template and every preset pass the schema and the limits", () => {
    const allowedVariables = SERVER_VARIABLES.map((v) => v.key);
    for (const template of MESSAGE_TEMPLATES) {
      const message = template.create();
      expect(builtMessageSchema.safeParse(message).success).toBe(true);
      expect(validateMessage(message, { allowedVariables })).toEqual([]);
    }

    const everything = createMessage(MESSAGE_PRESETS.map((p) => p.draft));
    expect(validateMessage(everything, { allowedVariables })).toEqual([]);
  });

  test("the builder offers the presets the page promises", () => {
    expect(MESSAGE_PRESETS.map((p) => p.id)).toEqual([
      "advanced-embed", "custom-banner", "buttons", "foldout", "link-account-buttons", "welcome-embed", "welcome-banner", "rules-embed", "rules-banner",
      "invite-embed", "invite-banner", "mods-embed", "mods-banner", "links-embed", "links-banner",
    ]);
  });

  test("survives a JSON round trip, and junk parses to null", () => {
    const message = MESSAGE_TEMPLATES[1]!.create();
    expect(parseBuiltMessage(JSON.parse(JSON.stringify(message)))).toEqual(message);
    expect(parseBuiltMessage({ version: 2, elements: [] })).toBeNull();
    expect(parseBuiltMessage(null)).toBeNull();
  });

  test("rejects banner uploads that aren't https", () => {
    const message = three();
    const bad = { ...message, elements: [{ ...message.elements[0], image: { url: "http://cdn.example/a.png" } }] };
    expect(parseBuiltMessage(bad)).toBeNull();
  });
});

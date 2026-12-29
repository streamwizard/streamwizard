import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BANNER_RECOMMENDED_SIZE, BLANK_EMBED_PRESET, banner, createMessage, type BannerElement, type BuiltMessage, WELCOME_VARIABLES } from "@repo/discord-message";
import { getBuilderThemes } from "../../message-builder-themes";
import { BannerPanel } from "./banner/banner-panel";
import { hasLook, LOOKS, withLook } from "./banner/looks";
import { previewWords } from "./banner-preview";
import { MessageBuilder } from "./message-builder";
import { cropToBanner, fitWithin } from "./prepare-picture";

const draw = (value: BuiltMessage, more: Partial<React.ComponentProps<typeof MessageBuilder>> = {}) =>
  renderToStaticMarkup(
    <MessageBuilder value={value} onChange={() => {}} presets={[BLANK_EMBED_PRESET]} variables={[]} themes={getBuilderThemes()} bot={{ name: "Bot" }} {...more} />,
  );

test("the themes come before the message, and only where there can be banners", () => {
  const html = draw(createMessage([banner("Rules")]));
  expect(html.indexOf('aria-label="Classic theme"')).toBeGreaterThan(-1);
  expect(html.indexOf('aria-label="Classic theme"')).toBeLessThan(html.indexOf("Edit banner"));
  expect(draw(createMessage([BLANK_EMBED_PRESET.draft]))).not.toContain("Classic theme");
});

test("something can be added above the first part and below every one, until it is full", () => {
  const message = createMessage([banner("Welcome"), banner("Rules")]);
  const adds = (html: string) => [...html.matchAll(/aria-label="(Add (?:above|below)[^"]+)"/g)].map(([, label]) => label);
  expect(adds(draw(message))).toEqual(["Add above Welcome banner", "Add below Welcome banner", "Add below Rules banner"]);
  expect(adds(draw(message, { maxElements: 2 }))).toEqual([]);
  expect(adds(draw(message, { disabled: true }))).toEqual([]);
});

test("a picture that moves goes without the words, and says so", () => {
  const moving = { ...createMessage([banner("Rules")]), themeId: "lofi-rain" };
  expect(draw(moving)).toContain("This picture moves");
  expect(draw(moving)).not.toContain("Show the text on the banner");
  expect(draw({ ...moving, themeId: "classic" })).toContain("Show the text on the banner");
});

test("an example of a member's name is what Discord shows on a banner, not a mention", () => {
  const [element] = createMessage([banner("Welcome {user} to {server}")]).elements;
  expect(previewWords(element as BannerElement, "classic", WELCOME_VARIABLES)?.text).toBe("Welcome Wumpus to Wumpus Wizards");
});

const pictures = [{ key: "member" as const, label: "Their profile picture", url: "https://cdn.example/a.png" }];
const panel = (patch: object, more: Partial<React.ComponentProps<typeof BannerPanel>> = {}) => {
  const [element] = createMessage([{ type: "banner", text: "Hi", drawText: true, image: null, ...patch }]).elements;
  return renderToStaticMarkup(
    <BannerPanel
      banner={element as BannerElement}
      themeId="classic"
      imageUrl={undefined}
      variables={[]}
      pictures={pictures}
      tab="text"
      onTab={() => {}}
      focus={0}
      onChange={() => {}}
      copyLook={() => undefined}
      {...more}
    />,
  );
};

test("the settings of the first banner are next to the message without a click", () => {
  const html = draw(createMessage([banner("Welcome"), banner("Rules")]));
  expect(html).toContain('aria-label="Banner 1 of 2"');
  expect(html).toContain('value="Welcome"');
  expect(html).not.toContain('value="Rules"');
  expect(draw(createMessage([banner("Welcome")]))).toContain('aria-label="Banner"');
});

test("a message without a banner offers one where there can be banners", () => {
  const message = createMessage([BLANK_EMBED_PRESET.draft]);
  const presets = [{ ...BLANK_EMBED_PRESET, id: "banner", draft: banner("Hi") }];
  expect(draw(message, { presets })).toContain("Add a banner");
  expect(draw(message, { presets, maxElements: 1 })).not.toContain("Add a banner");
  expect(draw(message)).not.toContain("Add a banner");
});

test("a still banner can get a profile picture, a moving one can't", () => {
  expect(panel({ picture: "member" }, { tab: "picture" })).toContain("Line around it");
  expect(panel({}, { pictures: [] })).not.toMatch(/role="tab"[^>]*>Picture</);
  expect(panel({}, { pictures: [], onUploadImage: async () => "" })).toMatch(/role="tab"[^>]*>Picture</);
  expect(panel({})).toMatch(/role="tab"[^>]*>Picture</);
  expect(panel({ picture: "member" }, { tab: "picture", themeId: "lofi-rain" })).toContain("This background moves");
});

test("a banner can get a picture of their own, and says why the server's icon isn't there", () => {
  const tab = (patch: object, more = {}) => panel(patch, { tab: "picture", ...more });
  const upload = { onUploadImage: async () => "" };
  expect(tab({})).not.toContain("Your own picture");
  expect(tab({}, upload)).toMatch(/Your own picture.*Upload/);
  expect(tab({}, { ...upload, onPickImage: async () => null })).toMatch(/Your own picture.*Choose/);

  const own = tab({ picture: { url: "https://cdn.example/logo.png" } }, upload);
  expect(own).toMatch(/aria-pressed="true"[^>]*><img src="https:\/\/cdn.example\/logo.png"/);
  expect(own).toContain("Line around it");
  expect(own).not.toContain("A gif stands still");
  expect(tab({ picture: { url: "https://cdn.example/logo.gif" } }, upload)).toContain("A gif stands still");

  const missing = "Your server doesn't have an icon yet.".replace("'", "&#x27;");
  const noIcon = { pictures: [...pictures, { key: "server" as const, label: "Your server's icon", missing: "Your server doesn't have an icon yet." }] };
  expect(tab({}, noIcon)).toContain("Your server&#x27;s icon");
  expect(tab({}, noIcon)).not.toContain(missing);
  // It had one when they picked it.
  expect(tab({ picture: "server" }, noIcon)).toContain(missing);
  expect(tab({ picture: "server" }, noIcon)).not.toContain("Line around it");
});

test("the look of the words can be changed where there are words", () => {
  expect(panel({})).toContain("Shadow and effects");
  expect(panel({ drawText: false })).not.toContain("Shadow and effects");
  expect(panel({}, { themeId: "lofi-rain" })).not.toContain("Shadow and effects");
  // Colours don't move, so on those there can be words.
  expect(panel({ backdrop: { colors: [0] } }, { themeId: "lofi-rain" })).toContain("Shadow and effects");
});

test("everything on a banner has its own color, where there is something to color", () => {
  expect(panel({ subtitle: "There" })).toContain("Color of the smaller text");
  expect(panel({})).not.toContain("Color of the smaller text");
  expect(panel({ drawText: false })).not.toContain("Color of the big text");
  expect(panel({ style: { effect: "glow" } })).toContain("Effect color");
  expect(panel({ style: { effect: "none" } })).not.toContain("Effect color");
  // Only a shadow falls somewhere.
  expect(panel({ style: { effect: "hard" } })).toContain("It falls to the");
  expect(panel({ style: { effect: "glow" } })).not.toContain("It falls to the");
});

test("the layout names the sides, and only has what does something", () => {
  const layout = (patch: object) => panel(patch, { tab: "layout" });
  const row = layout({ picture: "member" });
  const PAIR = ["Where the picture goes", "At the edges", "Space between picture and text"];
  for (const words of [...PAIR, "Move left or right", "Move up or down", "Banner height"]) expect(row).toContain(words);
  for (const words of ["Justify", "Align", "Gap"]) expect(row).not.toContain(words);
  // They stay in the same order when the picture goes on top.
  for (const html of [row, layout({ picture: "member", tall: true })]) expect(html.indexOf("Move left or right")).toBeLessThan(html.indexOf("Move up or down"));
  // One thing alone has no order and nothing next to it.
  for (const words of PAIR) expect(layout({})).not.toContain(words);
  expect(layout({})).toContain("Move left or right");
  expect(layout({})).not.toContain("Line up the text");
  expect(layout({ subtitle: "There" })).toContain("Line up the text");
});

test("a look keeps how big the words are, and is only picked while all of it is there", () => {
  const [clean, neon] = LOOKS;
  const style = withLook({ size: 80, subtitleSize: 60, colorEnd: 1 }, neon!.style);
  expect(style).toMatchObject({ size: 80, subtitleSize: 60, font: neon!.style.font });
  expect(style.colorEnd).toBeUndefined();
  expect([hasLook(style, neon!.style), hasLook(style, clean!.style), hasLook({ ...style, effectColor: 1 }, neon!.style)]).toEqual([true, false, false]);
});

test("a picture can only be uploaded where there is a place for it", () => {
  const upload = { onUploadImage: async () => "", onPickImage: async () => null };
  // One button: the app's window has uploading in it.
  const html = panel({}, { tab: "background", ...upload });
  expect(html).toContain("Choose a picture");
  expect(html).not.toContain("Upload a picture");
  expect(panel({}, { tab: "background", onUploadImage: upload.onUploadImage })).toContain("Upload a picture");
  expect(panel({}, { tab: "background" })).toContain("set up here");
});

test("a picture is cut to the shape of a banner around its middle, and never made larger", () => {
  const ratio = BANNER_RECOMMENDED_SIZE.width / BANNER_RECOMMENDED_SIZE.height;
  const photo = cropToBanner({ width: 4000, height: 3000 });
  expect(photo).toMatchObject({ x: 0, cropWidth: 4000, width: 1635, height: 381 });
  expect(photo.y).toBeCloseTo((3000 - 4000 / ratio) / 2);
  const wide = cropToBanner({ width: 3000, height: 100 });
  expect(wide).toMatchObject({ y: 0, cropHeight: 100, height: 100 });
  expect(wide.x).toBeCloseTo((3000 - 100 * ratio) / 2);
  expect(cropToBanner({ width: 4000, height: 3000 }, true)).toMatchObject({ x: 0, width: 1635, height: 735 });
  expect(fitWithin({ width: 4000, height: 3000 }, 256)).toMatchObject({ cropWidth: 4000, cropHeight: 3000, width: 256, height: 192 });
  expect(fitWithin({ width: 20, height: 10 }, 256)).toMatchObject({ width: 20, height: 10 });
});

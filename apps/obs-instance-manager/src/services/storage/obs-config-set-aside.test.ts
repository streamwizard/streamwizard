import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  bucket,
  cfgDir,
  CONFIG_BASE,
  enc,
  ID,
  MEDIA,
  mediaDir,
  ops,
  OVERLAY,
  resetOps,
  s3,
  TEMPLATE,
  text,
  USER,
  writeLocal,
} from "./obs-config.test-bucket";

const {
  deleteObsMediaFile,
  eraseLocalConfig,
  hasPulledConfig,
  moveObsMediaFile,
  persistAndRemoveLocalConfig,
  pullObsConfig,
  pushObsConfig,
  pushObsMediaFile,
  removeLocalConfig,
  setAsideUnpulledConfig,
} = await import("./obs-config");

const SCENE = "basic/scenes/Main.json";
const SERVICE = "basic/profiles/StreamWizard/service.json";
const ASIDE = join(CONFIG_BASE, `.set-aside-${ID}`);
const aside = (rel: string) => Bun.file(join(ASIDE, "obs-studio", rel)).text();

// A config dir no pull finished: template files (or OBS defaults), no manifest.
async function writeUnpulledDir(content = "template"): Promise<void> {
  await writeLocal(join(cfgDir, SCENE), content);
  await writeLocal(join(cfgDir, "global.ini"), content);
}

const expectSavedConfigUntouched = () => {
  expect(ops.put).toEqual([]);
  expect(ops.deleted).toEqual([]);
  expect(text(`${OVERLAY}${SCENE}`)).toBe("user");
};

beforeEach(() => {
  bucket.set(`${TEMPLATE}${SCENE}`, enc("template"));
  bucket.set(`${OVERLAY}${SCENE}`, enc("user"));
  bucket.set(`${OVERLAY}global.ini`, enc("user"));
});

describe("a config dir no pull finished", () => {
  test("a start sets it aside and boots from the saved config", async () => {
    await writeUnpulledDir();
    await pullObsConfig(USER, ID);

    expectSavedConfigUntouched();
    expect(await Bun.file(join(cfgDir, SCENE)).text()).toBe("user");
    expect(await hasPulledConfig(ID)).toBe(true);
    expect(await aside(SCENE)).toBe("template");
  });

  test("a start that can't reach S3 doesn't boot from it", async () => {
    await writeUnpulledDir();
    s3.failPut = () => true;
    s3.failList = () => true;
    await expect(pullObsConfig(USER, ID)).rejects.toThrow("list failed");
    expect(await readdir(CONFIG_BASE)).toEqual([`.set-aside-${ID}`]);
  });

  test("an autosave refuses it, also when S3 fails, and leaves it without a manifest", async () => {
    await writeUnpulledDir();
    await expect(pushObsConfig(USER, ID, { deletes: false })).rejects.toThrow("not pushed");
    s3.failPut = () => true;
    await expect(pushObsConfig(USER, ID, { deletes: false })).rejects.toThrow("not pushed");

    expectSavedConfigUntouched();
    expect(await hasPulledConfig(ID)).toBe(false);
  });

  test("a stop sets it aside without retrying a push", async () => {
    const sleep = spyOn(Bun, "sleep");
    await writeUnpulledDir();
    expect(await persistAndRemoveLocalConfig(USER, ID)).toBe(true);
    expect(sleep).not.toHaveBeenCalled();
    sleep.mockRestore();

    expectSavedConfigUntouched();
    expect(await aside(SCENE)).toBe("template");
    expect(await readdir(CONFIG_BASE)).toEqual([`.set-aside-${ID}`]);
  });

  test("an unreadable manifest counts as none", async () => {
    await writeUnpulledDir();
    await writeLocal(join(CONFIG_BASE, ID, ".sync-manifest.json"), "");
    expect(await hasPulledConfig(ID)).toBe(false);
    await pullObsConfig(USER, ID);
    expectSavedConfigUntouched();
  });

  // Saves used to create a manifest too, also when nothing was pulled.
  for (const [what, manifest] of [
    ["nothing", { version: 1, config: {}, media: {} }],
    ["only media", { version: 1, config: {}, media: { "a.mp4": { size: 1, mtimeMs: 1, hash: "", source: "overlay" } } }],
  ] as const) {
    test(`a manifest that lists ${what} and doesn't say it was pulled counts as none`, async () => {
      await writeUnpulledDir();
      await writeLocal(join(CONFIG_BASE, ID, ".sync-manifest.json"), JSON.stringify(manifest));
      expect(await hasPulledConfig(ID)).toBe(false);
      await pullObsConfig(USER, ID);
      expectSavedConfigUntouched();
      expect(await aside(SCENE)).toBe("template");
    });
  }

  test("media uploads, renames and deletes in it reach S3 but don't make it look pulled", async () => {
    await writeUnpulledDir();
    await writeLocal(join(mediaDir, "a.mp4"), "a");
    await pushObsMediaFile(USER, ID, "a.mp4");
    await writeLocal(join(mediaDir, "b.mp4"), "a");
    await moveObsMediaFile(USER, ID, "a.mp4", "b.mp4");
    expect(text(`${MEDIA}b.mp4`)).toBe("a");
    await deleteObsMediaFile(USER, ID, "b.mp4");
    expect(await hasPulledConfig(ID)).toBe(false);
  });
});

describe("a pulled config dir", () => {
  const manifestPath = join(CONFIG_BASE, ID, ".sync-manifest.json");

  test("with a manifest from before it said so is still pushed, also once every file is gone", async () => {
    await writeLocal(join(cfgDir, SCENE), "newer");
    const entry = { size: 4, mtimeMs: 1, hash: "x", source: "overlay" };
    await writeLocal(manifestPath, JSON.stringify({ version: 1, config: { [SCENE]: entry }, media: {} }));

    await pushObsConfig(USER, ID);
    expect(text(`${OVERLAY}${SCENE}`)).toBe("newer");

    await rm(join(cfgDir, SCENE));
    await pushObsConfig(USER, ID);
    expect(ops.deleted).toEqual([`${OVERLAY}${SCENE}`]);
    expect(await hasPulledConfig(ID)).toBe(true);
  });

  test("that held no files to sync is pushed once OBS writes some", async () => {
    bucket.clear();
    await pullObsConfig(USER, ID);
    await pushObsConfig(USER, ID);
    await writeLocal(join(cfgDir, SCENE), "first scene");
    await pushObsConfig(USER, ID);
    expect(text(`${OVERLAY}${SCENE}`)).toBe("first scene");
  });
});

describe("the dir that was set aside", () => {
  test("holds the newest one only, without the stream key", async () => {
    await writeUnpulledDir("first");
    expect(await setAsideUnpulledConfig(ID)).toBe(true);
    await writeUnpulledDir("second");
    await writeLocal(join(cfgDir, SERVICE), '{"settings":{"key":"live_x"}}');
    expect(await setAsideUnpulledConfig(ID)).toBe(true);

    expect(await readdir(CONFIG_BASE)).toEqual([`.set-aside-${ID}`]);
    expect(await aside(SCENE)).toBe("second");
    expect(await aside(SERVICE)).not.toContain("live_x");
  });

  test("stays through later stops and goes with the instance", async () => {
    await writeUnpulledDir();
    await pullObsConfig(USER, ID);
    await persistAndRemoveLocalConfig(USER, ID);
    await removeLocalConfig(ID);
    expect(await aside(SCENE)).toBe("template");

    await eraseLocalConfig(ID);
    expect(await readdir(CONFIG_BASE)).toEqual([]);
  });

  test("a pulled dir and a dir with only media are not set aside", async () => {
    await writeLocal(join(mediaDir, "late.mp4"), "video");
    expect(await setAsideUnpulledConfig(ID)).toBe(false);
    await pullObsConfig(USER, ID);
    expect(text(`${MEDIA}late.mp4`)).toBe("video");
    expect(await setAsideUnpulledConfig(ID)).toBe(false);

    resetOps();
    await rm(join(CONFIG_BASE, ID), { recursive: true });
    expect(await setAsideUnpulledConfig(ID)).toBe(false);
  });
});

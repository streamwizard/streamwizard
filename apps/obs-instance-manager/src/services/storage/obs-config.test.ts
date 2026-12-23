import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, renameSync, symlinkSync } from "node:fs";
import { mkdtemp, readdir, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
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
  text,
  USER,
  writeLocal,
} from "./obs-config.test-bucket";

const {
  pullObsConfig,
  pushObsConfig,
  pushObsMediaFile,
  moveObsMediaFile,
  deleteObsMediaFile,
  removeLocalConfig,
  persistAndRemoveLocalConfig,
} = await import("./obs-config");

// Only a dir a pull made is ever pushed.
beforeEach(async () => {
  await pullObsConfig(USER, ID);
});

describe("pushObsConfig", () => {
  test("uploads only synced paths, and nothing the second time", async () => {
    await writeLocal(join(cfgDir, "basic/scenes/Main.json"), "{}");
    await writeLocal(join(cfgDir, "global.ini"), "[General]");
    await writeLocal(join(cfgDir, "logs/2026.txt"), "log");
    await writeLocal(join(cfgDir, "plugin_config/obs-browser/Cache/Cache_Data/index"), "x");
    await writeLocal(join(cfgDir, "plugin_config/obs-websocket/config.json"), '{"server_password":"pw"}');
    await writeLocal(join(cfgDir, "basic/profiles/StreamWizard/service.json"), '{"key":"live_x"}');
    await writeLocal(join(mediaDir, "intro.mp4"), "video");
    await writeLocal(join(mediaDir, ".upload-abc.tmp"), "partial");

    await pushObsConfig(USER, ID);
    expect(ops.put.sort()).toEqual([`${OVERLAY}basic/scenes/Main.json`, `${OVERLAY}global.ini`, `${MEDIA}intro.mp4`]);

    resetOps();
    await pushObsConfig(USER, ID);
    expect(ops.put).toEqual([]);
    expect(ops.deleted).toEqual([]);
  });

  test("a new mtime with identical content is not re-uploaded; changed content is", async () => {
    const scene = join(cfgDir, "basic/scenes/Main.json");
    await writeLocal(scene, '{"a":1}');
    await pushObsConfig(USER, ID);
    resetOps();

    const later = new Date(Date.now() + 60_000);
    await utimes(scene, later, later);
    await pushObsConfig(USER, ID);
    expect(ops.put).toEqual([]);

    await writeLocal(scene, '{"a":2}');
    await pushObsConfig(USER, ID);
    expect(ops.put).toEqual([`${OVERLAY}basic/scenes/Main.json`]);
    expect(text(`${OVERLAY}basic/scenes/Main.json`)).toBe('{"a":2}');
  });

  test("mirrors local deletes, except when deletes are off", async () => {
    const scene = join(cfgDir, "basic/scenes/Old.json");
    await writeLocal(scene, "{}");
    await pushObsConfig(USER, ID);
    await rm(scene);
    resetOps();

    await pushObsConfig(USER, ID, { deletes: false });
    expect(ops.deleted).toEqual([]);

    await pushObsConfig(USER, ID);
    expect(ops.deleted).toEqual([`${OVERLAY}basic/scenes/Old.json`]);
    expect(bucket.has(`${OVERLAY}basic/scenes/Old.json`)).toBe(false);
  });

  test("a failed upload throws and is retried by the next push", async () => {
    await writeLocal(join(cfgDir, "global.ini"), "a");
    await writeLocal(join(cfgDir, "user.ini"), "b");
    s3.failPut = (key) => key.endsWith("user.ini");

    await expect(pushObsConfig(USER, ID)).rejects.toThrow("1 file(s) failed");
    expect(ops.put).toEqual([`${OVERLAY}global.ini`]);

    s3.failPut = null;
    resetOps();
    await pushObsConfig(USER, ID);
    expect(ops.put).toEqual([`${OVERLAY}user.ini`]);
  });

  test("a folder swapped for a link during a push: nothing from behind the link is uploaded", async () => {
    // More files than are uploaded at once, so some are opened after the swap.
    const names = Array.from({ length: 20 }, (_, i) => `Scene ${i}.json`);
    const outside = await mkdtemp(join(tmpdir(), "obs-config-outside-"));
    for (const name of names) {
      await writeLocal(join(cfgDir, "basic/scenes", name), "scene");
      await writeLocal(join(outside, name), "not ours");
    }
    s3.failPut = () => {
      if (!existsSync(join(cfgDir, "basic/moved"))) {
        renameSync(join(cfgDir, "basic/scenes"), join(cfgDir, "basic/moved"));
        symlinkSync(outside, join(cfgDir, "basic/scenes"));
      }
      return false;
    };

    await expect(pushObsConfig(USER, ID, { deletes: false })).rejects.toThrow("failed to sync");
    expect(ops.put.length).toBeGreaterThan(0);
    expect(ops.put.filter((key) => text(key) !== "scene")).toEqual([]);
    await rm(outside, { recursive: true });
  });

  test("does nothing when the local dir is gone", async () => {
    bucket.set(`${OVERLAY}global.ini`, enc("keep"));
    await pushObsConfig(USER, ID);
    expect(ops.put).toEqual([]);
    expect(ops.deleted).toEqual([]);
    expect(bucket.has(`${OVERLAY}global.ini`)).toBe(true);
  });
});

describe("removing the local dir", () => {
  test("also clears what an interrupted pull or removal left", async () => {
    await writeLocal(join(cfgDir, "global.ini"), "x");
    await writeLocal(join(CONFIG_BASE, `.pull-${ID}`, "obs-studio", "global.ini"), "x");
    await writeLocal(join(CONFIG_BASE, `.removed-${ID}`, "obs-studio", "global.ini"), "x");

    await removeLocalConfig(ID);
    expect(await readdir(CONFIG_BASE)).toEqual([]);
  });
});

describe("the final push after a stop", () => {
  const sleeps: number[] = [];
  let sleepSpy: ReturnType<typeof spyOn<typeof Bun, "sleep">>;

  beforeEach(() => {
    sleeps.length = 0;
    sleepSpy = spyOn(Bun, "sleep").mockImplementation(async (ms) => {
      sleeps.push(ms as number);
    });
  });
  afterEach(() => sleepSpy.mockRestore());

  test("keeps the dir when every attempt fails", async () => {
    await writeLocal(join(cfgDir, "global.ini"), "newest");
    s3.failPut = () => true;

    expect(await persistAndRemoveLocalConfig(USER, ID)).toBe(false);
    expect(sleeps).toHaveLength(2);
    expect(await Bun.file(join(cfgDir, "global.ini")).text()).toBe("newest");

    // The next start still gets it to S3.
    s3.failPut = null;
    await pullObsConfig(USER, ID);
    expect(text(`${OVERLAY}global.ini`)).toBe("newest");
  });

  test("removes the dir once a retry got everything to S3", async () => {
    await writeLocal(join(cfgDir, "global.ini"), "newest");
    let attempts = 0;
    s3.failPut = () => ++attempts === 1;

    expect(await persistAndRemoveLocalConfig(USER, ID)).toBe(true);
    expect(text(`${OVERLAY}global.ini`)).toBe("newest");
    expect(await readdir(CONFIG_BASE)).toEqual([]);
  });
});

describe("single media files", () => {
  test("upload, rename and delete touch only their own keys", async () => {
    await pullObsConfig(USER, ID);
    await writeLocal(join(mediaDir, "a.mp4"), "aaa");
    await writeLocal(join(mediaDir, "big.mp4"), "bbb");
    await pushObsConfig(USER, ID);
    resetOps();

    await writeLocal(join(mediaDir, "c.mp4"), "ccc");
    await pushObsMediaFile(USER, ID, "c.mp4");
    expect(ops.put).toEqual([`${MEDIA}c.mp4`]);

    resetOps();
    await rm(join(mediaDir, "a.mp4"));
    await writeLocal(join(mediaDir, "renamed.mp4"), "aaa");
    await moveObsMediaFile(USER, ID, "a.mp4", "renamed.mp4");
    expect(ops.put).toEqual([]);
    expect(ops.copy).toEqual([`${MEDIA}a.mp4->${MEDIA}renamed.mp4`]);
    expect(ops.deleted).toEqual([`${MEDIA}a.mp4`]);

    resetOps();
    await rm(join(mediaDir, "big.mp4"));
    await deleteObsMediaFile(USER, ID, "big.mp4");
    expect(ops.deleted).toEqual([`${MEDIA}big.mp4`]);

    // The manifest followed every op, so a full push has nothing left to do.
    resetOps();
    await pushObsConfig(USER, ID);
    expect(ops.put).toEqual([]);
    expect(ops.deleted).toEqual([]);
  });
});

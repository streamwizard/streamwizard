import { beforeEach, describe, expect, test } from "bun:test";
import { type FileHandle, open, readdir, readlink, rm, symlink } from "node:fs/promises";
import { join, relative } from "node:path";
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

const { pullObsConfig, pushObsConfig, removeLocalConfig, hasPulledConfig } = await import("./obs-config");

describe("pullObsConfig", () => {
  test("seeds the manifest so the first push uploads nothing", async () => {
    bucket.set(`${TEMPLATE}basic/scenes/Default.json`, enc("{}"));
    bucket.set(`${TEMPLATE}basic/profiles/StreamWizard/basic.ini`, enc("[Video]"));
    bucket.set(`${OVERLAY}basic/scenes/Main.json`, enc('{"user":1}'));
    bucket.set(`${MEDIA}intro.mp4`, enc("video"));

    await pullObsConfig(USER, ID);
    expect(await Bun.file(join(cfgDir, "basic/profiles/StreamWizard/basic.ini")).text()).toBe("[Video]");
    expect(await Bun.file(join(mediaDir, "intro.mp4")).text()).toBe("video");

    resetOps();
    await pushObsConfig(USER, ID);
    expect(ops.put).toEqual([]);
    expect(ops.deleted).toEqual([]);
  });

  test("template files go to the overlay only once changed, and are never deleted from it", async () => {
    bucket.set(`${TEMPLATE}basic/scenes/Default.json`, enc("{}"));
    await pullObsConfig(USER, ID);
    resetOps();

    await writeLocal(join(cfgDir, "basic/scenes/Default.json"), '{"edited":true}');
    await pushObsConfig(USER, ID);
    expect(ops.put).toEqual([`${OVERLAY}basic/scenes/Default.json`]);

    await removeLocalConfig(ID);
    bucket.delete(`${OVERLAY}basic/scenes/Default.json`);
    await pullObsConfig(USER, ID);
    await rm(join(cfgDir, "basic/scenes/Default.json"));
    resetOps();
    await pushObsConfig(USER, ID);
    expect(ops.deleted).toEqual([]);
  });

  test("prunes keys the policy no longer keeps instead of downloading them", async () => {
    bucket.set(`${OVERLAY}basic/scenes/Main.json`, enc("{}"));
    bucket.set(`${OVERLAY}logs/old.txt`, enc("log"));
    bucket.set(`${OVERLAY}plugin_config/obs-browser/GPUCache/data_0`, enc("x"));
    bucket.set(`${OVERLAY}basic/profiles/StreamWizard/service.json`, enc("{}"));
    bucket.set(`${MEDIA}.upload-x.tmp`, enc("partial"));

    await pullObsConfig(USER, ID);
    expect(ops.deleted.sort()).toEqual(
      [
        `${MEDIA}.upload-x.tmp`,
        `${OVERLAY}basic/profiles/StreamWizard/service.json`,
        `${OVERLAY}logs/old.txt`,
        `${OVERLAY}plugin_config/obs-browser/GPUCache/data_0`,
      ].sort(),
    );
    expect(await Bun.file(join(cfgDir, "logs/old.txt")).exists()).toBe(false);
    expect([...bucket.keys()]).toEqual([`${OVERLAY}basic/scenes/Main.json`]);
  });

  test("pushes a leftover local dir before pulling over it", async () => {
    bucket.set(`${OVERLAY}basic/scenes/Main.json`, enc("old"));
    await pullObsConfig(USER, ID);
    await writeLocal(join(cfgDir, "basic/scenes/Main.json"), "newer");

    await pullObsConfig(USER, ID);
    expect(text(`${OVERLAY}basic/scenes/Main.json`)).toBe("newer");
    expect(await Bun.file(join(cfgDir, "basic/scenes/Main.json")).text()).toBe("newer");
  });

  test("keeps a leftover dir it can't push, but still re-applies the template profile", async () => {
    bucket.set(`${TEMPLATE}basic/profiles/StreamWizard/basic.ini`, enc("[Video] plan"));
    bucket.set(`${OVERLAY}basic/scenes/Main.json`, enc("old"));
    await pullObsConfig(USER, ID);
    await writeLocal(join(cfgDir, "basic/scenes/Main.json"), "newer");
    await writeLocal(join(cfgDir, "basic/profiles/StreamWizard/basic.ini"), "[Video] edited");
    await writeLocal(join(cfgDir, "basic/profiles/Other/basic.ini"), "[Video] extra");
    // What the last run started with; the plan may have changed since.
    await writeLocal(join(CONFIG_BASE, ID, ".plan-video.json"), "{}");
    s3.failPut = () => true;

    await pullObsConfig(USER, ID);
    expect(await Bun.file(join(cfgDir, "basic/scenes/Main.json")).text()).toBe("newer");
    expect(await Bun.file(join(cfgDir, "basic/profiles/StreamWizard/basic.ini")).text()).toBe("[Video] plan");
    expect(await Bun.file(join(cfgDir, "basic/profiles/Other/basic.ini")).exists()).toBe(false);
    expect(await Bun.file(join(CONFIG_BASE, ID, ".plan-video.json")).exists()).toBe(false);
  });

  test("doesn't start from a leftover dir whose profile folder is behind a link", async () => {
    bucket.set(`${TEMPLATE}basic/profiles/StreamWizard/basic.ini`, enc("[Video] plan"));
    await pullObsConfig(USER, ID);
    const elsewhere = join(CONFIG_BASE, "elsewhere");
    await writeLocal(join(elsewhere, "profiles/Other/basic.ini"), "not ours");
    await rm(join(cfgDir, "basic"), { recursive: true });
    await symlink(elsewhere, join(cfgDir, "basic"));
    await writeLocal(join(cfgDir, "global.ini"), "newer");
    s3.failPut = () => true;

    await expect(pullObsConfig(USER, ID)).rejects.toThrow("Symlinked paths are not allowed");
    expect((await readdir(elsewhere, { recursive: true })).sort()).toEqual(["profiles", "profiles/Other", "profiles/Other/basic.ini"]);
    expect(await Bun.file(join(cfgDir, "global.ini")).text()).toBe("newer");
  });
});

describe("starting an instance", () => {
  test("a first start with nothing saved yet boots from the template", async () => {
    bucket.set(`${TEMPLATE}basic/scenes/Default.json`, enc("template"));

    await pullObsConfig(USER, ID);

    expect(await Bun.file(join(cfgDir, "basic/scenes/Default.json")).text()).toBe("template");
    expect(await hasPulledConfig(ID)).toBe(true);
  });

  test("folder placeholder objects in the bucket are not files", async () => {
    bucket.set(`${TEMPLATE}basic/`, enc(""));
    bucket.set(`${TEMPLATE}basic/scenes/`, enc(""));
    bucket.set(`${TEMPLATE}basic/scenes/Default.json`, enc("{}"));

    await pullObsConfig(USER, ID);
    expect(await Bun.file(join(cfgDir, "basic/scenes/Default.json")).text()).toBe("{}");
  });

  test("a leftover dir with only media can't be booted from when it can't be pushed", async () => {
    bucket.set(`${OVERLAY}global.ini`, enc("user"));
    await writeLocal(join(mediaDir, "late.mp4"), "video");
    s3.failPut = () => true;

    await expect(pullObsConfig(USER, ID)).rejects.toThrow("failed to sync");

    s3.failPut = null;
    await pullObsConfig(USER, ID);
    expect(await Bun.file(join(cfgDir, "global.ini")).text()).toBe("user");
    expect(await Bun.file(join(mediaDir, "late.mp4")).text()).toBe("video");
  });
});

describe("a pull that fails partway", () => {
  const SCENE = "basic/scenes/Main.json";
  const localDirs = () => readdir(CONFIG_BASE);

  beforeEach(() => {
    bucket.set(`${TEMPLATE}${SCENE}`, enc("template"));
    bucket.set(`${TEMPLATE}global.ini`, enc("template"));
    bucket.set(`${OVERLAY}${SCENE}`, enc("user"));
    bucket.set(`${OVERLAY}global.ini`, enc("user"));
    bucket.set(`${MEDIA}intro.mp4`, enc("video"));
  });

  const failures: [string, () => void][] = [
    ["listing the template", () => (s3.failList = (p) => p === TEMPLATE)],
    ["listing the saved config", () => (s3.failList = (p) => p === OVERLAY)],
    ["downloading one saved file", () => (s3.failGet = (k) => k === `${OVERLAY}${SCENE}`)],
    ["getting a saved file without its content", () => (s3.noBody = (k) => k === `${OVERLAY}${SCENE}`)],
    ["listing the media", () => (s3.failList = (p) => p === MEDIA)],
    ["downloading a media file", () => (s3.failGet = (k) => k === `${MEDIA}intro.mp4`)],
  ];

  for (const [step, breakIt] of failures) {
    test(`${step}: throws, leaves nothing on disk, and no later push touches the saved config`, async () => {
      breakIt();
      await expect(pullObsConfig(USER, ID)).rejects.toThrow();
      expect(await localDirs()).toEqual([]);

      s3.failList = null;
      s3.failGet = null;
      s3.noBody = null;
      await pushObsConfig(USER, ID, { deletes: false }); // autosave
      await pushObsConfig(USER, ID); // stop
      await pullObsConfig(USER, ID); // next start, with its leftover push

      expect(ops.put).toEqual([]);
      expect(text(`${OVERLAY}${SCENE}`)).toBe("user");
      expect(text(`${OVERLAY}global.ini`)).toBe("user");
      expect(await Bun.file(join(cfgDir, SCENE)).text()).toBe("user");
    });
  }

  test("files are not visible to a push while the pull is still running", async () => {
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    let reached = () => {};
    const atOverlay = new Promise<void>((r) => (reached = r));
    s3.holdGet = async (key) => {
      if (key !== `${OVERLAY}${SCENE}`) return;
      reached();
      await held;
    };

    const pulling = pullObsConfig(USER, ID);
    await atOverlay;
    await pushObsConfig(USER, ID);
    expect(ops.put).toEqual([]);

    release();
    await pulling;
    expect(await Bun.file(join(cfgDir, SCENE)).text()).toBe("user");
  });

  test("what a manager crash left of a half-done pull is dropped by the next one", async () => {
    await writeLocal(join(CONFIG_BASE, `.pull-${ID}`, "obs-studio", "basic/scenes/Extra.json"), "template");

    await pullObsConfig(USER, ID);

    expect(await localDirs()).toEqual([ID]);
    expect(await Bun.file(join(cfgDir, "basic/scenes/Extra.json")).exists()).toBe(false);
  });
});

describe("what a pull writes", () => {
  test("takes a file name as long as the file system allows", async () => {
    const name = `${"n".repeat(250)}.json`;
    bucket.set(`${OVERLAY}basic/scenes/${name}`, enc("{}"));
    await pullObsConfig(USER, ID);
    expect(await Bun.file(join(cfgDir, "basic/scenes", name)).text()).toBe("{}");
  });

  test("is on disk before the dir gets its name, and the name right after", async () => {
    bucket.set(`${TEMPLATE}basic/scenes/Default.json`, enc("{}"));
    bucket.set(`${OVERLAY}global.ini`, enc("user"));
    bucket.set(`${MEDIA}intro.mp4`, enc("video"));

    // Every fsync, by the path the file or folder had at that moment.
    const synced: string[] = [];
    const probe = await open(CONFIG_BASE);
    const proto = Object.getPrototypeOf(probe);
    await probe.close();
    const original = proto.sync;
    proto.sync = async function (this: FileHandle) {
      synced.push(relative(CONFIG_BASE, await readlink(`/proc/self/fd/${this.fd}`)));
      return original.call(this);
    };
    try {
      await pullObsConfig(USER, ID);
    } finally {
      proto.sync = original;
    }

    const pulled = (await readdir(join(CONFIG_BASE, ID), { recursive: true })).map((p) => join(`.pull-${ID}`, p));
    expect(pulled).toContain(`.pull-${ID}/.sync-manifest.json`);
    expect(synced).toEqual(expect.arrayContaining([...pulled, `.pull-${ID}`]));
    expect(synced.at(-1)).toBe("");
  });
});

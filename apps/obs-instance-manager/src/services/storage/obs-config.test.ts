import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { existsSync, renameSync, symlinkSync } from "node:fs";
import { mkdtemp, mkdir, readdir, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const CONFIG_BASE = await mkdtemp(join(tmpdir(), "obs-config-test-"));
process.env.OBS_CONFIG_BASE = CONFIG_BASE;

// In-memory bucket behind a fake S3 client. Counts mutating calls so tests can
// assert exactly what a push sent.
const bucket = new Map<string, Uint8Array>();
const ops = { put: [] as string[], deleted: [] as string[], copy: [] as string[] };
let failPut: ((key: string) => boolean) | null = null;
let failList: ((prefix: string) => boolean) | null = null;
let failGet: ((key: string) => boolean) | null = null;
let noBody: ((key: string) => boolean) | null = null;
let holdGet: ((key: string) => Promise<void>) | null = null;

const send = async (cmd: { constructor: { name: string }; input: any }) => {
  const input = cmd.input;
  switch (cmd.constructor.name) {
    case "ListObjectsV2Command": {
      if (failList?.(input.Prefix)) throw new Error("list failed");
      const Contents = [...bucket.keys()]
        .filter((k) => k.startsWith(input.Prefix))
        .map((Key) => ({ Key, ETag: `"${Key}"`, Size: bucket.get(Key)!.byteLength }));
      return { Contents, IsTruncated: false };
    }
    case "GetObjectCommand": {
      if (failGet?.(input.Key)) throw new Error("get failed");
      await holdGet?.(input.Key);
      const data = bucket.get(input.Key);
      if (!data) throw new Error("NoSuchKey");
      if (noBody?.(input.Key)) return {};
      return { Body: { transformToWebStream: () => new Response(data).body } };
    }
    case "PutObjectCommand": {
      if (failPut?.(input.Key)) throw new Error("put failed");
      bucket.set(input.Key, new Uint8Array(input.Body));
      ops.put.push(input.Key);
      return {};
    }
    case "DeleteObjectsCommand": {
      for (const { Key } of input.Delete.Objects) {
        bucket.delete(Key);
        ops.deleted.push(Key);
      }
      return { Errors: [] };
    }
    case "CopyObjectCommand": {
      const from = decodeURIComponent(input.CopySource).slice("test-bucket/".length);
      const data = bucket.get(from);
      if (!data) throw new Error("NoSuchKey");
      bucket.set(input.Key, data);
      ops.copy.push(`${from}->${input.Key}`);
      return {};
    }
  }
  throw new Error(`unexpected command ${cmd.constructor.name}`);
};

mock.module("@/clients/s3", () => ({ s3ForKey: () => ({ send }), S3_BUCKET: "test-bucket" }));

const {
  pullObsConfig,
  pushObsConfig,
  pushObsMediaFile,
  moveObsMediaFile,
  deleteObsMediaFile,
  removeLocalConfig,
  hasPulledConfig,
  persistAndRemoveLocalConfig,
} = await import("./obs-config");

const USER = "user-1";
const ID = "inst-1";
const OVERLAY = `obs-configs/${USER}/${ID}/`;
const MEDIA = `obs-media/${USER}/${ID}/`;
const TEMPLATE = "obs-templates/default/";
const cfgDir = join(CONFIG_BASE, ID, "obs-studio");
const mediaDir = join(CONFIG_BASE, ID, "media");

const enc = (s: string) => new TextEncoder().encode(s);
const text = (k: string) => new TextDecoder().decode(bucket.get(k));

async function writeLocal(path: string, content: string) {
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, content);
}

function resetOps() {
  ops.put.length = 0;
  ops.deleted.length = 0;
  ops.copy.length = 0;
}

beforeEach(async () => {
  bucket.clear();
  resetOps();
  failPut = null;
  failList = null;
  failGet = null;
  noBody = null;
  holdGet = null;
  await removeLocalConfig(ID);
});

afterAll(async () => {
  await rm(CONFIG_BASE, { recursive: true, force: true });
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
    failPut = (key) => key.endsWith("user.ini");

    await expect(pushObsConfig(USER, ID)).rejects.toThrow("1 file(s) failed");
    expect(ops.put).toEqual([`${OVERLAY}global.ini`]);

    failPut = null;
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
    failPut = () => {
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
    await writeLocal(join(cfgDir, "basic/scenes/Main.json"), "newer");

    await pullObsConfig(USER, ID);
    expect(text(`${OVERLAY}basic/scenes/Main.json`)).toBe("newer");
    expect(await Bun.file(join(cfgDir, "basic/scenes/Main.json")).text()).toBe("newer");
  });

  test("keeps a leftover dir it can't push, but still re-applies the template profile", async () => {
    bucket.set(`${TEMPLATE}basic/profiles/StreamWizard/basic.ini`, enc("[Video] plan"));
    bucket.set(`${OVERLAY}basic/scenes/Main.json`, enc("old"));
    await writeLocal(join(cfgDir, "basic/scenes/Main.json"), "newer");
    await writeLocal(join(cfgDir, "basic/profiles/StreamWizard/basic.ini"), "[Video] edited");
    await writeLocal(join(cfgDir, "basic/profiles/Other/basic.ini"), "[Video] extra");
    failPut = () => true;

    await pullObsConfig(USER, ID);
    expect(await Bun.file(join(cfgDir, "basic/scenes/Main.json")).text()).toBe("newer");
    expect(await Bun.file(join(cfgDir, "basic/profiles/StreamWizard/basic.ini")).text()).toBe("[Video] plan");
    expect(await Bun.file(join(cfgDir, "basic/profiles/Other/basic.ini")).exists()).toBe(false);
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
    failPut = () => true;

    await expect(pullObsConfig(USER, ID)).rejects.toThrow("failed to sync");

    failPut = null;
    await pullObsConfig(USER, ID);
    expect(await Bun.file(join(cfgDir, "global.ini")).text()).toBe("user");
    expect(await Bun.file(join(mediaDir, "late.mp4")).text()).toBe("video");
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
    failPut = () => true;

    expect(await persistAndRemoveLocalConfig(USER, ID)).toBe(false);
    expect(sleeps).toHaveLength(2);
    expect(await Bun.file(join(cfgDir, "global.ini")).text()).toBe("newest");

    // The next start still gets it to S3.
    failPut = null;
    await pullObsConfig(USER, ID);
    expect(text(`${OVERLAY}global.ini`)).toBe("newest");
  });

  test("removes the dir once a retry got everything to S3", async () => {
    await writeLocal(join(cfgDir, "global.ini"), "newest");
    let attempts = 0;
    failPut = () => ++attempts === 1;

    expect(await persistAndRemoveLocalConfig(USER, ID)).toBe(true);
    expect(text(`${OVERLAY}global.ini`)).toBe("newest");
    expect(await readdir(CONFIG_BASE)).toEqual([]);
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
    ["listing the template", () => (failList = (p) => p === TEMPLATE)],
    ["listing the saved config", () => (failList = (p) => p === OVERLAY)],
    ["downloading one saved file", () => (failGet = (k) => k === `${OVERLAY}${SCENE}`)],
    ["getting a saved file without its content", () => (noBody = (k) => k === `${OVERLAY}${SCENE}`)],
    ["listing the media", () => (failList = (p) => p === MEDIA)],
    ["downloading a media file", () => (failGet = (k) => k === `${MEDIA}intro.mp4`)],
  ];

  for (const [step, breakIt] of failures) {
    test(`${step}: throws, leaves nothing on disk, and no later push touches the saved config`, async () => {
      breakIt();
      await expect(pullObsConfig(USER, ID)).rejects.toThrow();
      expect(await localDirs()).toEqual([]);

      failList = null;
      failGet = null;
      noBody = null;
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
    holdGet = async (key) => {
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

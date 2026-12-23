import { afterAll, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = await mkdtemp(join(tmpdir(), "secrets-test-"));
process.env.OBS_CONFIG_BASE = join(ROOT, "configs");

const { clearStreamKey, injectObsWsPassword, injectStreamKey } = await import("./secrets");

const ID = "inst-1";
const PROFILE = join(ROOT, "configs", ID, "obs-studio", "basic", "profiles", "StreamWizard");
const WS_DIR = join(ROOT, "configs", ID, "obs-studio", "plugin_config", "obs-websocket");
const OUTSIDE = join(ROOT, "elsewhere");
const KEY_FILE = '{"settings":{"key":"live_other","server":"auto"}}';

const json = async (path: string) => JSON.parse(await readFile(path, "utf8"));

beforeEach(async () => {
  await rm(join(ROOT, "configs"), { recursive: true, force: true });
  await rm(OUTSIDE, { recursive: true, force: true });
  await mkdir(OUTSIDE, { recursive: true });
  await writeFile(join(OUTSIDE, "service.json"), KEY_FILE);
  await writeFile(join(OUTSIDE, "config.json"), KEY_FILE);
});

afterAll(() => rm(ROOT, { recursive: true, force: true }));

test("writes the stream key into the profile and clears it again", async () => {
  await mkdir(PROFILE, { recursive: true });
  await writeFile(join(PROFILE, "service.json"), '{"settings":{"server":"auto"}}');

  await injectStreamKey(ID, "live_mine");
  expect(await json(join(PROFILE, "service.json"))).toEqual({ settings: { server: "auto", key: "live_mine" } });

  await clearStreamKey(ID);
  expect(await json(join(PROFILE, "service.json"))).toEqual({ settings: { server: "auto", key: "" } });
});

test("sets the websocket password, with or without a config file there", async () => {
  await injectObsWsPassword(ID, "first");
  expect(await json(join(WS_DIR, "config.json"))).toMatchObject({ server_password: "first", server_port: 4455 });
  await injectObsWsPassword(ID, "second");
  expect(await json(join(WS_DIR, "config.json"))).toMatchObject({ server_password: "second" });
});

test("doesn't read or write through a linked file or folder", async () => {
  await mkdir(PROFILE, { recursive: true });
  await symlink(join(OUTSIDE, "service.json"), join(PROFILE, "service.json"));
  await mkdir(join(WS_DIR, ".."), { recursive: true });
  await symlink(OUTSIDE, WS_DIR);

  await expect(injectStreamKey(ID, "live_mine")).rejects.toThrow();
  await expect(clearStreamKey(ID)).rejects.toThrow();
  await expect(injectObsWsPassword(ID, "pw")).rejects.toThrow();

  expect(await readFile(join(OUTSIDE, "service.json"), "utf8")).toBe(KEY_FILE);
  expect(await readFile(join(OUTSIDE, "config.json"), "utf8")).toBe(KEY_FILE);
});

test("clearing the key of an instance without a config dir creates nothing", async () => {
  await clearStreamKey(ID);
  expect(await readdir(join(ROOT, "configs")).catch(() => [])).toEqual([]);
});

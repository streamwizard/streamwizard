import { beforeEach, describe, expect, test } from "bun:test";
import type { ReserveUserAssetInput } from "@repo/supabase/queries/assets/assets";
import { type NeutralEvent, NeutralEventSchema } from "@repo/workflows/events/types";
import { createPhotoSaver, type PhotoDeps } from "./save-photo";

const USER = "0e0e0000-0000-4000-8000-0000000000a1";
const PHOTO = "0e0e0000-0000-4000-8000-0000000000c3";
const NOW = new Date("2026-12-29T15:30:12Z");
const KEY = `assets/${USER}/staging/${PHOTO}/stream-photo-2026-12-29T15-30-12.webp`;

let reserved: ReserveUserAssetInput[];
let stored: string[];
let events: NeutralEvent[];
let deps: PhotoDeps;

beforeEach(() => {
  reserved = [];
  stored = [];
  events = [];
  deps = {
    environment: "staging",
    storage: { putObject: async (key, _body, contentType) => void stored.push(key, contentType) },
    quotaMb: async () => null,
    readyKey: async () => null,
    reserve: async (input) => reserved.push(input) > 0,
    confirm: async () => "ready",
    handIn: async (_userId, event) => events.push(NeutralEventSchema.parse(event)) > 0,
    now: () => NOW,
  };
});
const save = (changed: Partial<PhotoDeps> = {}, open = true) => createPhotoSaver({ ...deps, ...changed })({ photoId: PHOTO, wait: { userId: USER, open }, picture: new Uint8Array(3) });
const photo = () => (events[0]?.type === "phone.photo" ? events[0].data : null);

describe("a photo of the stream", () => {
  test("goes in the streamer's media, and the workflow hears where it is", async () => {
    expect(await save()).toBe("ok");
    expect(stored).toEqual([KEY, "image/webp"]);
    expect(reserved[0]).toMatchObject({ id: PHOTO, userId: USER, key: KEY, kind: "image", mimeType: "image/webp", sizeBytes: 3, quotaBytes: 100 * 1024 * 1024 });
    expect(photo()).toEqual({ photoId: PHOTO, key: KEY, problem: null });
  });

  test("sent again: not stored twice, but the workflow hears it again", async () => {
    expect(await save({ readyKey: async () => KEY })).toBe("ok");
    expect(stored).toEqual([]);
    expect(photo()?.key).toBe(KEY);
  });

  test("the workflow stopped waiting: it is kept, and nobody is told", async () => {
    expect(await save({}, false)).toBe("ok");
    expect(stored).toHaveLength(2);
    expect(events).toEqual([]);
  });

  test.each([
    ["no_room", "no_room", { reserve: async () => false }],
    ["no_storage", "failed", { storage: null }],
  ] satisfies [string, string, Partial<PhotoDeps>][])("%s: the workflow hears there is no photo", async (result, problem, changed) => {
    expect(await save(changed)).toBe(result as never);
    expect(stored).toEqual([]);
    expect(photo()).toEqual({ photoId: PHOTO, key: null, problem: problem as never });
  });

  test("the workflow engine is away: the phone tries again", async () => {
    expect(await save({ handIn: async () => false })).toBe("unavailable");
  });
});

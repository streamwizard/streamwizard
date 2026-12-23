import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { R2Storage } from "@repo/storage";
import { keepAdminLog } from "@/lib/admin-log/test-admin-log";
import { MAX_ANIMATED_BYTES } from "@/lib/cms/media/media";
import {
  avif,
  gif,
  gifFrame,
  jpeg,
  jpegSegment,
  orientation,
  png,
  pngChunk,
} from "@/lib/cms/media/image-file/__fixtures__/images";

// Confirming an upload looks at the bytes that were stored: only an image that
// is what the browser announced, and nothing more, becomes ready.
//
// The image picker reads the library page by page, and nothing else.

const ID = "bbbbbbbb-0000-4000-8000-000000000002";
const KEY = `cms/2026/12/${ID}/shot.png`;

interface Row {
  id: string;
  key: string;
  status: string;
  mime_type: string;
  size_bytes: number;
  width: number;
  height: number;
}

let row: Row;
let stored: { bytes: Uint8Array<ArrayBuffer>; contentType: string };
let done: string[] = [];
let inserted: Record<string, unknown> | null = null;
let rpcs: unknown[] = [];
let altAnswer: { data: unknown; error: unknown } = { data: null, error: null };
/** Whether storing an image with its cache lifetime works. */
let cacheWorks = true;

/** Just the calls a confirm and an upload make on cms_assets. */
const fakeClient = {
  rpc: async (name: string, args: unknown) => {
    rpcs.push({ name, args });
    return altAnswer;
  },
  from: () => ({
    insert: async (values: Record<string, unknown>) => {
      inserted = values;
      return { error: null };
    },
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }),
    update: ({ status }: { status: string }) => {
      done.push(status);
      const query = { eq: () => query, select: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) };
      return query;
    },
    delete: () => {
      done.push("row deleted");
      const query = { eq: () => query, error: null };
      return query;
    },
  }),
};

const fakeStorage: Pick<R2Storage, "headObject" | "getObject" | "putObject" | "deleteObject" | "presignPut"> = {
  headObject: async () => ({ size: stored.bytes.length, contentType: stored.contentType }),
  getObject: async () => {
    done.push("read");
    return stored.bytes;
  },
  putObject: async (key, body, contentType, cacheControl) => {
    if (!cacheWorks) throw new Error("storage is down");
    expect([key, body, contentType]).toEqual([row.key, stored.bytes, row.mime_type]);
    done.push(`kept ${cacheControl}`);
  },
  presignPut: async () => "https://storage.example/1",
  deleteObject: async (key) => void done.push(`deleted ${key}`),
};

const realAssertAdmin = await import("@/lib/auth/assert-admin");
mock.module("@/lib/auth/assert-admin", () => ({ ...realAssertAdmin, assertAdmin: async () => ID }));
const realAdmin = await import("@repo/supabase/next/admin");
mock.module("@repo/supabase/next/admin", () => ({
  ...realAdmin,
  supabaseAdmin: fakeClient,
  createAdminClient: () => fakeClient,
}));
const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {} }));
const cmsStorage = await import("@/lib/cms/media/storage");
const assets = await import("@repo/supabase/queries/cms/assets");
const sentry = await import("@repo/sentry");
await keepAdminLog();
const {
  confirmCmsUploadAction,
  createCmsUploadAction,
  findCmsImageAction,
  listCmsMediaAction,
  listImagesWithoutAltAction,
  updateCmsAssetAction,
  updateCmsAssetFocusAction,
} = await import("./media");
const revalidate = await import("@/lib/cms/publish/revalidate");

const KEPT = "kept public, max-age=31536000, immutable";
const DISCARDED = ["removing", `deleted ${KEY}`, "row deleted"];

/** Announces `bytes` as a PNG of 4 x 3, the size of the fixture, and stores them. */
function upload(bytes: Uint8Array<ArrayBuffer>, announced: Partial<Row> = {}) {
  row = {
    id: ID,
    key: KEY,
    status: "pending",
    mime_type: "image/png",
    size_bytes: bytes.length,
    width: 4,
    height: 3,
    ...announced,
  };
  stored = { bytes, contentType: row.mime_type };
}

beforeAll(() => {
  spyOn(cmsStorage, "requireCmsStorage").mockReturnValue(fakeStorage as R2Storage);
});
afterAll(() => {
  mock.restore();
});
beforeEach(() => {
  done = [];
  cacheWorks = true;
});

describe("confirmCmsUploadAction", () => {
  test("accepts an image that is what was announced", async () => {
    upload(png());
    expect(await confirmCmsUploadAction(ID)).toMatchObject({ error: null, asset: { id: ID } });
    expect(done).toEqual(["read", "ready", KEPT]);
  });

  test("an image that can't be stored with its cache lifetime is still there", async () => {
    const report = spyOn(sentry, "reportError").mockImplementation(() => {});
    cacheWorks = false;
    upload(png());
    expect(await confirmCmsUploadAction(ID)).toMatchObject({ error: null, asset: { id: ID } });
    expect(done).toEqual(["read", "ready"]);
    expect(report).toHaveBeenCalledTimes(1);
    report.mockRestore();
  });

  test("discards an animation over its own limit", async () => {
    const frames = Array.from({ length: Math.ceil(MAX_ANIMATED_BYTES / gifFrame.length) }, () => gifFrame);
    upload(gif(...frames), { mime_type: "image/gif", width: 6, height: 5 });
    expect((await confirmCmsUploadAction(ID)).error).toContain("animated image is too big. The limit is 2 MB");
    expect(done).toEqual(["read", ...DISCARDED]);
  });

  test("discards a file of another type or with other dimensions", async () => {
    for (const announced of [{ mime_type: "image/jpeg" }, { width: 5 }, { height: 4 }]) {
      done = [];
      upload(png(), announced);
      expect(await confirmCmsUploadAction(ID)).toEqual({
        error: "The uploaded file didn't match what was announced. Try again.",
        asset: null,
      });
      expect(done).toEqual(["read", ...DISCARDED]);
    }
  });

  test("discards a file with more in it than the picture", async () => {
    const block = orientation(1);
    for (const [bytes, announced] of [
      [png({ extra: [pngChunk("eXIf", block)] }), {}],
      [jpeg({ extra: [jpegSegment(0xe1, "Exif\0\0", block)] }), { mime_type: "image/jpeg", width: 40, height: 30 }],
      [avif({ items: ["av01", "Exif"] }), { mime_type: "image/avif", width: 64, height: 48 }],
    ] as const) {
      done = [];
      upload(bytes, announced);
      const result = await confirmCmsUploadAction(ID);
      expect(result.asset).toBeNull();
      expect(result.error).toMatch(/wasn't prepared for the site|holds more than the picture/);
      expect(done).toEqual(["read", ...DISCARDED]);
    }
  });

  test("discards something that isn't an image", async () => {
    upload(new TextEncoder().encode("<svg/>"));
    expect((await confirmCmsUploadAction(ID)).error).toContain("SVG isn't allowed");
    expect(done).toEqual(["read", ...DISCARDED]);
  });

  test("doesn't read a file of another length", async () => {
    upload(png(), { size_bytes: 1 });
    expect((await confirmCmsUploadAction(ID)).error).toContain("didn't match");
    expect(done).toEqual(DISCARDED);
  });
});

describe("updateCmsAssetAction", () => {
  const refresh = spyOn(revalidate, "revalidateCms").mockResolvedValue(true);
  const save = () => updateCmsAssetAction(ID, { alt: " OBS ", decorative: false });
  beforeEach(() => {
    rpcs = [];
    refresh.mockClear();
  });

  test("refreshes what the database queued with the new alt text", async () => {
    altAnswer = { data: 7, error: null };
    expect(await save()).toEqual({ error: null });
    expect(rpcs).toEqual([
      { name: "cms_set_asset_alt", args: { p_id: ID, p_alt: "OBS", p_decorative: false, p_cache_tags: ["cms:taxonomy"] } },
    ]);
    expect(refresh.mock.calls).toEqual([[["cms:taxonomy"], "stale", { queuedIds: [7] }]]);
  });

  test("refreshes nothing when the alt text is the same, or the image is gone", async () => {
    altAnswer = { data: null, error: null };
    expect(await save()).toEqual({ error: null });
    altAnswer = { data: null, error: { code: "P0001", message: "cms_not_found" } };
    expect(await save()).toEqual({ error: "That image doesn't exist anymore." });
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("updateCmsAssetFocusAction", () => {
  const refresh = spyOn(revalidate, "revalidateCms").mockResolvedValue(true);
  const POST = "cccccccc-0000-4000-8000-000000000001";
  const footprint = { id: POST, type: "blog", slug: "a", category_ids: [], tag_ids: [], author_ids: [] };
  const live = { before: footprint, after: footprint, refresh_id: 8 };
  const save = () => updateCmsAssetFocusAction({ id: ID, x: 20, y: 80 });
  beforeEach(() => {
    rpcs = [];
    refresh.mockClear();
  });

  test("refreshes the live posts that crop the image, and nothing else", async () => {
    altAnswer = { data: [live], error: null };
    expect(await save()).toEqual({ error: null });
    expect(rpcs).toEqual([
      { name: "cms_set_asset_focus", args: { p_id: ID, p_x: 20, p_y: 80, p_cache_tags: ["cms:taxonomy"] } },
    ]);
    const [tags, , options] = refresh.mock.calls[0]!;
    expect(tags).toContain(`cms:content:${POST}`);
    expect(tags).not.toContain("cms:taxonomy");
    expect(options).toEqual({ queuedIds: [8] });
  });

  test("refreshes the authors too when it is an avatar", async () => {
    altAnswer = { data: [{ before: null, after: null, refresh_id: 7 }, live], error: null };
    expect(await save()).toEqual({ error: null });
    const [tags, , options] = refresh.mock.calls[0]!;
    expect(tags).toEqual(expect.arrayContaining(["cms:taxonomy", `cms:content:${POST}`]));
    expect(options).toEqual({ queuedIds: [7, 8] });
  });

  test("takes whole percentages only, and says when the image is gone", async () => {
    for (const [x, y] of [[-1, 0], [0, 101], [1.5, 0], [Number.NaN, 0]] as const)
      expect((await updateCmsAssetFocusAction({ id: ID, x, y })).error).not.toBeNull();
    expect(rpcs).toEqual([]);
    altAnswer = { data: null, error: { code: "P0001", message: "cms_not_found" } };
    expect(await save()).toEqual({ error: "That image doesn't exist anymore." });
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("createCmsUploadAction", () => {
  const request = {
    fileName: "a.png",
    mimeType: "image/png",
    size: 10,
    width: 4,
    height: 3,
    alt: "OBS",
    decorative: false,
    purpose: "content",
  } as const;

  test("keeps the fingerprint, and does without one from an older tab", async () => {
    const fingerprint = "0a".repeat(32);
    expect((await createCmsUploadAction({ ...request, fingerprint })).error).toBeNull();
    expect(inserted).toMatchObject({ fingerprint });
    expect((await createCmsUploadAction(request)).error).toBeNull();
    expect(inserted).toMatchObject({ fingerprint: null });
    inserted = null;
    expect((await createCmsUploadAction({ ...request, fingerprint: "nonsense" })).error).not.toBeNull();
    expect(inserted).toBeNull();
  });

  test("takes an image whose alt text comes later, with the other checks as they are", async () => {
    inserted = null;
    const later = { ...request, alt: "", altLater: true };
    expect((await createCmsUploadAction({ ...request, alt: "" })).error).toContain("Add alt text");
    expect((await createCmsUploadAction({ ...later, mimeType: "image/svg+xml" })).error).toContain("SVG");
    expect((await createCmsUploadAction({ ...later, size: 9 * 1024 * 1024 })).error).toContain("too big");
    expect((await createCmsUploadAction({ ...later, width: 12_001 })).error).not.toBeNull();
    expect(inserted).toBeNull();
    expect((await createCmsUploadAction(later)).error).toBeNull();
    expect(inserted).toMatchObject({ alt: "", is_decorative: false, status: "pending" });
  });

  test("keeps the file name as it was picked", async () => {
    const result = await createCmsUploadAction({
      // An e and a separate accent, the way a Mac writes it.
      fileName: "OBS re\u0301glages (v2).PNG",
      mimeType: "image/png",
      size: 10,
      width: 4,
      height: 3,
      alt: "OBS",
      decorative: false,
      purpose: "content",
    });
    expect(result.error).toBeNull();
    expect(inserted).toMatchObject({ original_name: "OBS r\u00e9glages (v2).PNG" });
    expect(String(inserted?.key)).toEndWith("/obs-reglages-v2.png");
  });
});

describe("findCmsImageAction", () => {
  test("finds a ready image by its fingerprint", async () => {
    const fingerprint = "0a".repeat(32);
    upload(png());
    const find = spyOn(assets, "selectCmsAssetByFingerprint");
    find.mockImplementation((async (_: unknown, wanted: string) => ({
      data: wanted === fingerprint ? row : null,
      error: null,
    })) as never);
    expect(await findCmsImageAction({ fingerprint })).toMatchObject({ error: null, asset: { id: ID } });
    expect(await findCmsImageAction({ fingerprint: "0b".repeat(32) })).toEqual({ error: null, asset: null });
    find.mockClear();
    expect((await findCmsImageAction({ fingerprint: "x" })).asset).toBeNull();
    expect(find).not.toHaveBeenCalled();
    find.mockRestore();
  });
});

describe("listCmsMediaAction", () => {
  const TOTAL = 60;
  const rows = Array.from({ length: TOTAL }, (_, i) => ({
    id: `image-${i}`,
    key: `cms/2026/12/image-${i}/shot.png`,
    original_name: i === 0 ? null : `Shot ${i}.png`,
    mime_type: "image/png",
    size_bytes: 1,
    width: 4,
    height: 3,
    alt: "",
    is_decorative: true,
    status: "ready",
    created_at: "2026-12-22T10:00:00Z",
  }));

  test("reaches every image, without checking which are used", async () => {
    const usage = spyOn(assets, "listCmsAssetUsage");
    spyOn(assets, "listCmsAssets").mockImplementation((async (_: unknown, __: unknown, page: number, size: number) => ({
      data: rows.slice((page - 1) * size, page * size),
      count: TOTAL,
      error: null,
      status: 200,
    })) as never);

    const seen: string[] = [];
    let page: number | null = 1;
    while (page) {
      const result = await listCmsMediaAction(page);
      expect(result).toMatchObject({ error: null, total: TOTAL });
      seen.push(...result.items.map((item) => item.fileName));
      page = result.nextPage;
    }
    expect(seen).toEqual(["shot.png", ...rows.slice(1).map((one) => one.original_name!)]);
    expect(usage).not.toHaveBeenCalled();
  });
});

describe("listImagesWithoutAltAction", () => {
  test("reads the page after the images that were skipped", async () => {
    const asked: unknown[] = [];
    spyOn(assets, "listCmsAssets").mockImplementation((async (_: unknown, filters: unknown, page: number) => {
      asked.push([filters, page]);
      return { data: [{ id: ID, key: KEY }], count: 60, error: null, status: 200 };
    }) as never);
    for (const skip of [0, 23, 24]) expect((await listImagesWithoutAltAction({ skip })).error).toBeNull();
    expect(asked).toEqual([1, 1, 2].map((page) => [{ needsAlt: true }, page]));
    expect((await listImagesWithoutAltAction({ skip: -1 })).error).not.toBeNull();
    expect(asked).toHaveLength(3);
  });
});

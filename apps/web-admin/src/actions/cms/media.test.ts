import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { R2Storage } from "@repo/storage";
import { avif, jpeg, jpegSegment, orientation, png, pngChunk } from "@/lib/cms/media/image-file/__fixtures__/images";

// Confirming an upload looks at the bytes that were stored: only an image that
// is what the browser announced, and nothing more, becomes ready.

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

/** Just the calls a confirm makes on cms_assets. */
const fakeClient = {
  from: () => ({
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }),
    update: () => {
      done.push("ready");
      const query = { eq: () => query, select: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) };
      return query;
    },
    delete: () => ({
      eq: async () => {
        done.push("row deleted");
        return { error: null };
      },
    }),
  }),
};

const fakeStorage: Pick<R2Storage, "headObject" | "getObject" | "deleteObject"> = {
  headObject: async () => ({ size: stored.bytes.length, contentType: stored.contentType }),
  getObject: async () => {
    done.push("read");
    return stored.bytes;
  },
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
const { confirmCmsUploadAction } = await import("./media");

const DISCARDED = [`deleted ${KEY}`, "row deleted"];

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
});

describe("confirmCmsUploadAction", () => {
  test("accepts an image that is what was announced", async () => {
    upload(png());
    expect(await confirmCmsUploadAction(ID)).toMatchObject({ error: null, asset: { id: ID } });
    expect(done).toEqual(["read", "ready"]);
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

import { afterAll, afterEach, beforeAll, expect, mock, spyOn, test } from "bun:test";
import { uploadMediaFile } from "./media-actions";

const LISTING = { files: [], used_bytes: 0, quota_bytes: 1 };

// The parts of XMLHttpRequest an upload uses. Like a browser, it refuses a
// header value that isn't Latin-1.
class FakeXhr {
  static last: FakeXhr | null = null;
  url = "";
  headers = new Headers();
  status = 201;
  responseText = JSON.stringify(LISTING);
  upload = {};
  onload: (() => void) | null = null;
  constructor() {
    FakeXhr.last = this;
  }
  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers.set(name, value);
  }
  send() {
    this.onload?.();
  }
}

const realXhr = globalThis.XMLHttpRequest;
beforeAll(async () => {
  spyOn(await import("@/lib/obs/node-token"), "nodeAuthHeader").mockResolvedValue("Bearer t");
  Object.assign(globalThis, { XMLHttpRequest: FakeXhr });
});
afterEach(() => {
  FakeXhr.last = null;
});
afterAll(() => {
  mock.restore();
  Object.assign(globalThis, { XMLHttpRequest: realXhr });
});

test.each(["alert.png", "Überraschung.mp4", "配信 開始 🎉.mp4", "100% & done?.webm"])(
  "uploads %s under its own name",
  async (name) => {
    expect(await uploadMediaFile("https://node.test/", "inst-1", new File(["x"], name))).toEqual(LISTING);
    const url = new URL(FakeXhr.last!.url);
    expect(url.origin + url.pathname).toBe("https://node.test/instances/inst-1/files");
    // How the node reads it: the decoded ?path= value.
    expect(url.searchParams.get("path")).toBe(name);
    expect(FakeXhr.last!.headers.get("Authorization")).toBe("Bearer t");
  },
);

test("a request the browser refuses fails the upload instead of leaving it waiting", async () => {
  const refuse = spyOn(FakeXhr.prototype, "setRequestHeader").mockImplementation(() => {
    throw new TypeError("not a valid header value");
  });
  try {
    await expect(uploadMediaFile("https://node.test", "inst-1", new File(["x"], "alert.png"))).rejects.toThrow(TypeError);
  } finally {
    refuse.mockRestore();
  }
});

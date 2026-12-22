import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, mock, spyOn } from "bun:test";
import { bytes, gif, gifExtension, gifFrame } from "@/lib/cms/media/image-file/__fixtures__/images";
import { MAX_ANIMATED_BYTES, type CmsUploadRequest } from "@/lib/cms/media/media";

// A GIF doesn't need a canvas, so the whole browser side runs here.

const actions = await import("@/actions/cms/media");
const replacing = await import("@/actions/cms/replace-image");
const { uploadCmsImage } = await import("./upload-image");

let announced: CmsUploadRequest[] = [];
let sent: { type: string; body: File }[] = [];

class FakeRequest {
  upload = {};
  status = 200;
  onload = () => {};
  private type = "";
  open() {}
  abort() {}
  setRequestHeader(_: string, value: string) {
    this.type = value;
  }
  send(body: File) {
    sent.push({ type: this.type, body });
    this.onload();
  }
}

const realRequest = globalThis.XMLHttpRequest;

beforeAll(() => {
  globalThis.XMLHttpRequest = FakeRequest as never;
  spyOn(actions, "createCmsUploadAction").mockImplementation(async (request) => {
    announced.push(request);
    return { error: null, upload: { id: "1", url: "https://storage.example/1" } };
  });
  spyOn(actions, "confirmCmsUploadAction").mockResolvedValue({ error: null, asset: null });
});
afterAll(() => {
  globalThis.XMLHttpRequest = realRequest;
  mock.restore();
});

const options = { alt: "", decorative: true, purpose: "content" } as const;

describe("uploadCmsImage", () => {
  it("takes the fingerprint of the file as it was picked, not of the prepared one", async () => {
    announced = [];
    const picked = gif(gifExtension(0xfe, "a note"), gifFrame);
    await uploadCmsImage(new File([picked], "a.gif", { type: "image/gif" }), options);
    expect(announced[0]!.fingerprint).toBe(createHash("sha256").update(picked).digest("hex"));
  });

  it("announces and sends the prepared image", async () => {
    announced = [];
    sent = [];
    const picture = gif(gifFrame);
    const file = new File([gif(gifExtension(0xfe, "a note"), gifFrame)], "a.gif", { type: "image/gif" });
    expect((await uploadCmsImage(file, options)).error).toBeNull();
    expect(announced).toMatchObject([{ fileName: "a.gif", mimeType: "image/gif", size: picture.length, width: 6, height: 5 }]);
    expect(sent.map(({ type }) => type)).toEqual(["image/gif"]);
    expect(await sent[0]!.body.bytes()).toEqual(picture);
  });

  it("sends an animation only up to its own limit", async () => {
    const frames = Array.from({ length: Math.ceil(MAX_ANIMATED_BYTES / gifFrame.length) }, () => gifFrame);
    const upload = (...parts: Uint8Array[]) => {
      announced = [];
      sent = [];
      return uploadCmsImage(new File([gif(...parts)], "a.gif", { type: "image/gif" }), options);
    };
    expect((await upload(...frames.slice(100))).error).toBeNull();
    expect(sent).toHaveLength(1);

    expect((await upload(...frames)).error).toContain("animated image is too big. The limit is 2 MB");
    expect([announced, sent]).toEqual([[], []]);
  });

  it("sends nothing when it is stopped while the image is prepared", async () => {
    announced = [];
    sent = [];
    const stop = new AbortController();
    const uploading = uploadCmsImage(new File([gif(gifFrame)], "a.gif", { type: "image/gif" }), { ...options, signal: stop.signal });
    stop.abort();
    await expect(uploading).rejects.toThrow();
    expect([announced, sent]).toEqual([[], []]);
  });

  it("sends nothing when the image can't be prepared", async () => {
    announced = [];
    sent = [];
    const damaged = new File([bytes(gif(gifFrame).slice(0, 20))], "a.gif", { type: "image/gif" });
    expect(await uploadCmsImage(damaged, options)).toEqual({
      error: "Couldn't read that image. Try another file.",
      asset: null,
    });
    expect([announced, sent]).toEqual([[], []]);
  });

  it("goes no further once it is stopped, whatever it was doing", async () => {
    const create = spyOn(actions, "createCmsUploadAction");
    const confirm = spyOn(actions, "confirmCmsUploadAction");
    const upload = (signal: AbortSignal, onProgress?: () => void) =>
      uploadCmsImage(new File([gif(gifFrame)], "a.gif", { type: "image/gif" }), { ...options, signal, onProgress });
    announced = [];
    sent = [];
    confirm.mockClear();

    // Before it began.
    expect(upload(AbortSignal.abort())).rejects.toThrow();
    await Bun.sleep(1);
    expect([announced, sent]).toEqual([[], []]);

    // While the server made room for it.
    const second = new AbortController();
    create.mockImplementationOnce(async () => {
      second.abort();
      return { error: null, upload: { id: "1", url: "https://storage.example/1" } };
    });
    expect(upload(second.signal)).rejects.toThrow();
    await Bun.sleep(1);
    expect(sent).toEqual([]);

    // When the file was just in.
    const third = new AbortController();
    const send = spyOn(FakeRequest.prototype, "send").mockImplementationOnce(function (this: FakeRequest) {
      third.abort();
      this.onload();
    });
    expect(upload(third.signal)).rejects.toThrow();
    await Bun.sleep(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
    send.mockRestore();
  });

  it("replaces an image instead of adding one, and asks again when no answer came", async () => {
    const confirm = spyOn(actions, "confirmCmsUploadAction");
    confirm.mockClear();
    const asked: unknown[] = [];
    let answers = 0;
    spyOn(replacing, "replaceCmsImageAction").mockImplementation(async (input) => {
      asked.push(input);
      if (++answers === 1) throw new TypeError("Failed to fetch");
      return { error: null, asset: null };
    });
    const upload = () =>
      uploadCmsImage(new File([gif(gifFrame)], "a.gif", { type: "image/gif" }), { ...options, replaces: "old" });
    expect((await upload()).error).toBeNull();
    expect(asked).toEqual([
      { id: "old", uploadId: "1" },
      { id: "old", uploadId: "1" },
    ]);
    await upload();
    expect(asked).toHaveLength(3);
    expect(confirm).not.toHaveBeenCalled();
  });
});

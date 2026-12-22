import { afterAll, beforeAll, describe, expect, it, mock, spyOn } from "bun:test";
import { bytes, gif, gifExtension, gifFrame } from "@/lib/cms/media/image-file/__fixtures__/images";
import type { CmsUploadRequest } from "@/lib/cms/media/media";

// A GIF doesn't need a canvas, so the whole browser side runs here.

const actions = await import("@/actions/cms/media");
const { uploadCmsImage } = await import("./upload-image");

let announced: CmsUploadRequest[] = [];
let sent: { type: string; body: File }[] = [];

class FakeRequest {
  upload = {};
  status = 200;
  onload = () => {};
  private type = "";
  open() {}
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
  it("announces and sends the prepared image", async () => {
    const picture = gif(gifFrame);
    const file = new File([gif(gifExtension(0xfe, "a note"), gifFrame)], "a.gif", { type: "image/gif" });
    expect((await uploadCmsImage(file, options)).error).toBeNull();
    expect(announced).toMatchObject([{ fileName: "a.gif", mimeType: "image/gif", size: picture.length, width: 6, height: 5 }]);
    expect(sent.map(({ type }) => type)).toEqual(["image/gif"]);
    expect(await sent[0]!.body.bytes()).toEqual(picture);
  });

  it("sends nothing when it is stopped while the image is prepared", async () => {
    announced = [];
    sent = [];
    const stop = new AbortController();
    const uploading = uploadCmsImage(new File([gif(gifFrame)], "a.gif", { type: "image/gif" }), { ...options, signal: stop.signal });
    stop.abort();
    expect((await uploading).asset).toBeNull();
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
});

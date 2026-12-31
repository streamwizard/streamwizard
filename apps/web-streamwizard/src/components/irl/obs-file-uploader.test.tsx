import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { installDom, later } from "../../../test/dom";

const dom = await installDom();
const listMediaFiles = spyOn(await import("@/lib/obs/media-actions"), "listMediaFiles");
const toastError = spyOn((await import("sonner")).toast, "error").mockReturnValue(1);
const { ObsFileUploader } = await import("./obs-file-uploader");

type Listing = Awaited<ReturnType<typeof listMediaFiles>>;
const listing = (path: string): Listing => ({ files: [{ path, size: 1, modified: "" }], used_bytes: 1, quota_bytes: 10 });
const uploader = (isRunning: boolean, instanceId = "i-1") => <ObsFileUploader apiUrl="https://node.example" instanceId={instanceId} isRunning={isRunning} />;

beforeEach(() => {
  listMediaFiles.mockReset();
  toastError.mockClear();
});
afterEach(() => dom.unmount());
afterAll(async () => {
  mock.restore();
  await dom.restore();
});

test("an instance that stops and runs again loads its files anew, without showing the old ones", async () => {
  const [first, second] = [later<Listing>(), later<Listing>()];
  listMediaFiles.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

  await dom.show(uploader(false));
  expect(dom.text()).toContain("Files are available while your instance is running");
  expect(listMediaFiles).not.toHaveBeenCalled();

  await dom.show(uploader(true));
  expect(dom.text()).toContain("Loading files…");
  await first.answer(listing("intro.mp4"));
  expect(dom.text()).toContain("intro.mp4");

  await dom.show(uploader(false));
  await dom.show(uploader(true));
  expect(dom.text()).toContain("Loading files…");
  expect(dom.text()).not.toContain("intro.mp4");
  await second.answer(listing("outro.mp4"));
  expect(dom.text()).toContain("outro.mp4");
  expect(listMediaFiles).toHaveBeenCalledTimes(2);
});

test("another instance loads its own files", async () => {
  listMediaFiles.mockImplementation(async (_apiUrl, id) => listing(`${id}.mp4`));
  await dom.show(uploader(true, "i-1"));
  await dom.show(uploader(true, "i-2"));
  expect(dom.text()).toContain("i-2.mp4");
  expect(listMediaFiles.mock.calls.map(([, id]) => id)).toEqual(["i-1", "i-2"]);
});

test("a list that can't be loaded says so and stops loading", async () => {
  listMediaFiles.mockRejectedValue(new Error("Failed to list files (500)"));
  await dom.show(uploader(true));
  expect(toastError).toHaveBeenCalledWith("Failed to list files (500)");
  expect(dom.text()).toContain("No files yet.");
});

import { expect, test } from "bun:test";
import type { CmsMediaItem } from "@/lib/cms/media/media-items";
import { createUploadQueue, type UploadQueueSteps } from "./upload-queue";

// The queue with uploads that wait until the test lets them go. A file's
// content is its fingerprint.

const image = (id: string) => ({ id }) as CmsMediaItem;
const files = (...names: string[]) => names.map((name) => new File([name.split(" ")[0]!], name));
/** Everything that was due has run. */
const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 1));

function setUp(changes: Partial<UploadQueueSteps> = {}) {
  const library = new Map<string, CmsMediaItem>();
  const sending = new Map<string, { progress: (percent: number) => void; finish: () => void; fail: (error: unknown) => void }>();
  const sent: string[] = [];
  const queue = createUploadQueue({
    fingerprint: (file) => file.text(),
    find: async (fingerprint) => library.get(fingerprint) ?? null,
    upload: (file, { signal, onProgress }) => {
      sent.push(file.name);
      return new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => resolve(null));
        sending.set(file.name, {
          progress: onProgress,
          fail: reject,
          finish: () => {
            const asset = image(file.name);
            library.set(file.name.split(" ")[0]!, asset);
            resolve({ error: null, asset });
          },
        });
      });
    },
    explain: (error) => `explained: ${(error as Error).message}`,
    ...changes,
  });
  return { queue, library, sending, sent, steps: () => queue.rows().map(({ state }) => state.step) };
}

test("uploads three at a time, in the order they came", async () => {
  const { queue, sending, sent, steps } = setUp();
  queue.add(files("a", "b", "c", "d", "e"));
  await settled();
  expect(sent).toEqual(["a", "b", "c"]);
  expect(steps()).toEqual(["uploading", "uploading", "uploading", "waiting", "waiting"]);
  sending.get("b")!.finish();
  await settled();
  expect(sent).toEqual(["a", "b", "c", "d"]);
  expect(steps()).toEqual(["uploading", "done", "uploading", "uploading", "waiting"]);
});

test("one that fails says why, never stops the others, and can go again", async () => {
  const { queue, sending, steps } = setUp({ atOnce: 1 });
  queue.add(files("a", "b"));
  await settled();
  sending.get("a")!.fail(new Error("offline"));
  await settled();
  expect(queue.rows()[0]!.state).toEqual({ step: "failed", error: "explained: offline" });
  sending.get("b")!.finish();
  await settled();
  expect(steps()).toEqual(["failed", "done"]);
  queue.retry(0);
  await settled();
  sending.get("a")!.finish();
  await settled();
  expect(steps()).toEqual(["done", "done"]);
});

test("gives the reason the server gave", async () => {
  const { queue } = setUp({ upload: async () => ({ error: "That image is too big.", asset: null }) });
  queue.add(files("a"));
  await settled();
  expect(queue.rows()[0]!.state).toEqual({ step: "failed", error: "That image is too big." });
});

test("one that is stopped makes room, and what it still does counts for nothing", async () => {
  const { queue, sending, sent, steps } = setUp({ atOnce: 1 });
  queue.add(files("a", "b", "c"));
  await settled();
  const first = sending.get("a")!;
  queue.stop(0);
  queue.stop(2);
  await settled();
  first.progress(80);
  first.finish();
  await settled();
  expect(steps()).toEqual(["stopped", "uploading", "stopped"]);
  expect(sent).toEqual(["a", "b"]);
});

test("a file that is sent can't be stopped any more, unless the page goes", async () => {
  const { queue, sending, steps } = setUp();
  queue.add(files("a", "b"));
  await settled();
  sending.get("a")!.progress(100);
  queue.stop(0);
  queue.stopAll();
  expect(steps()).toEqual(["uploading", "stopped"]);
  queue.stopAll({ now: true });
  expect(steps()).toEqual(["stopped", "stopped"]);
});

test("one that is in the library already waits for a choice, and holds nothing up", async () => {
  const { queue, library, sending, sent, steps } = setUp({ atOnce: 1 });
  library.set("a", image("old a")).set("b", image("old b"));
  queue.add(files("a", "b", "c"));
  await settled();
  expect(queue.rows()[0]!.state).toEqual({ step: "known", image: image("old a") });
  expect(steps()).toEqual(["known", "known", "uploading"]);
  queue.keep(0);
  queue.uploadAnyway(1);
  sending.get("c")!.finish();
  await settled();
  expect(steps()).toEqual(["kept", "uploading", "done"]);
  expect(sent).toEqual(["c", "b"]);
});

test("the same file twice in one go gets the same offer once the first is in", async () => {
  const { queue, sending, sent, steps } = setUp();
  queue.add(files("a (1)", "a (2)", "b"));
  await settled();
  expect(steps()).toEqual(["uploading", "waiting", "uploading"]);
  sending.get("a (1)")!.finish();
  await settled();
  expect(queue.rows()[1]!.state).toEqual({ step: "known", image: image("a (1)") });
  expect(sent).toEqual(["a (1)", "b"]);
});

test("the second of two takes over when the first is stopped", async () => {
  const { queue, sent, steps } = setUp();
  queue.add(files("a (1)", "a (2)"));
  await settled();
  queue.stop(0);
  await settled();
  expect(steps()).toEqual(["stopped", "uploading"]);
  expect(sent).toEqual(["a (1)", "a (2)"]);
});

test("files without a fingerprint are just uploaded", async () => {
  const { queue, sent } = setUp({ fingerprint: async () => null });
  queue.add(files("a (1)", "a (2)"));
  await settled();
  expect(sent).toEqual(["a (1)", "a (2)"]);
});

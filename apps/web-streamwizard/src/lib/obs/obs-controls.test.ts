import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { toast } from "sonner";
import { runObsControl, switchSceneFromButton, toggleStreamFromButton } from "./obs-controls";

const refuse = async () => {
  throw new Error("The output is already active.");
};

let failure: ReturnType<typeof spyOn<typeof toast, "error">>;
beforeEach(() => {
  failure = spyOn(toast, "error").mockReturnValue(1);
});
afterEach(() => {
  mock.restore();
});

test("says so when going live or ending the stream fails", async () => {
  await toggleStreamFromButton({ isStreaming: false, toggleStream: refuse });
  expect(failure).toHaveBeenLastCalledWith("Couldn't go live", { description: "The output is already active." });
  await toggleStreamFromButton({ isStreaming: true, toggleStream: refuse });
  expect(failure).toHaveBeenLastCalledWith("Couldn't end the stream", { description: "The output is already active." });
});

test("says so when a scene switch fails", async () => {
  const asked: string[] = [];
  const obs = { switchScene: (name: string) => (asked.push(name), refuse()) };
  await switchSceneFromButton(obs, "BRB");
  expect(asked).toEqual(["BRB"]);
  expect(failure).toHaveBeenLastCalledWith("Couldn't switch the scene", { description: "The output is already active." });
});

test("stays quiet when OBS did it", async () => {
  await runObsControl("Couldn't do that", async () => {});
  expect(failure).not.toHaveBeenCalled();
});

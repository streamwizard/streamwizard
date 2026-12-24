import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { toast } from "sonner";
import { runObsControl, setStreamingFromButton, switchSceneFromButton } from "./obs-controls";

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
  await setStreamingFromButton({ isStreaming: false, setStreaming: refuse });
  expect(failure).toHaveBeenLastCalledWith("Couldn't go live", { description: "The output is already active." });
  await setStreamingFromButton({ isStreaming: true, setStreaming: refuse });
  expect(failure).toHaveBeenLastCalledWith("Couldn't end the stream", { description: "The output is already active." });
});

test("asks for the state the button named, however often it is pressed", async () => {
  const asked: boolean[] = [];
  const setStreaming = async (live: boolean) => {
    asked.push(live);
  };
  await setStreamingFromButton({ isStreaming: false, setStreaming });
  await setStreamingFromButton({ isStreaming: false, setStreaming });
  expect(asked).toEqual([true, true]);
  await setStreamingFromButton({ isStreaming: true, setStreaming });
  await setStreamingFromButton({ isStreaming: true, setStreaming });
  expect(asked).toEqual([true, true, false, false]);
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

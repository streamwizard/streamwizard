import { expect, test } from "bun:test";
import { ObsRequestError, requestStreamState } from "./stream-state";

// Answers like obs-websocket: a start while live is refused with 500, a stop
// while not live with 501, and ToggleStream does the opposite of the state.
function fakeObs(live: boolean) {
  const obs = {
    live,
    request: async (requestType: string) => {
      if (requestType === "ToggleStream") obs.live = !obs.live;
      else if (requestType === "StartStream" && obs.live) throw new ObsRequestError("Request failed (code 500)", 500);
      else if (requestType === "StopStream" && !obs.live) throw new ObsRequestError("Request failed (code 501)", 501);
      else obs.live = requestType === "StartStream";
    },
  };
  return obs;
}

test("going live twice leaves the stream on", async () => {
  const obs = fakeObs(false);
  await requestStreamState(obs.request, true);
  await requestStreamState(obs.request, true);
  expect(obs.live).toBe(true);
});

test("ending the stream twice leaves it off", async () => {
  const obs = fakeObs(true);
  await requestStreamState(obs.request, false);
  await requestStreamState(obs.request, false);
  expect(obs.live).toBe(false);
});

test("passes on every other refusal and a missing answer", async () => {
  const refuse = (error: Error) => async () => {
    throw error;
  };
  await expect(requestStreamState(refuse(new ObsRequestError("Not ready", 207)), true)).rejects.toThrow("Not ready");
  // "Not running" is no answer to a start, and "already running" none to a stop.
  await expect(requestStreamState(refuse(new ObsRequestError("Not running", 501)), true)).rejects.toThrow("Not running");
  await expect(requestStreamState(refuse(new ObsRequestError("Running", 500)), false)).rejects.toThrow("Running");
  await expect(requestStreamState(refuse(new Error("OBS didn't answer in time.")), true)).rejects.toThrow("in time");
});

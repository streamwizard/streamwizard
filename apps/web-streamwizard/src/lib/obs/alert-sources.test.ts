import { expect, test } from "bun:test";
import { addAlertSource } from "./alert-sources";

/** An OBS that, like the real one, refuses a second input with a name it already has. */
function fakeObs(options: { refuseScene?: string } = {}) {
  const inputs = new Map<string, string>();
  const create = async (sceneName: string, inputName: string) => {
    if (inputs.has(inputName)) throw new Error("A source already exists by that input name.");
    if (sceneName === options.refuseScene) throw new Error("No source was found by that name.");
    inputs.set(inputName, sceneName);
  };
  return { scenes: () => [...inputs.values()], create };
}

test("puts the alert in _alerts and a copy in every scene picked", async () => {
  const obs = fakeObs();
  const result = await addAlertSource({
    sourceName: "Alerts",
    url: "https://widgets.test/alerts",
    scenes: ["IRL", "BRB", "Starting soon"],
    addSource: obs.create,
    addClone: obs.create,
  });
  expect(result).toEqual({ failedScenes: [] });
  expect(obs.scenes()).toEqual(["_alerts", "IRL", "BRB", "Starting soon"]);
});

test("names the scenes that didn't get a copy and still does the others", async () => {
  const obs = fakeObs({ refuseScene: "BRB" });
  const result = await addAlertSource({
    sourceName: "Alerts",
    url: "https://widgets.test/alerts",
    scenes: ["IRL", "BRB", "Starting soon"],
    addSource: obs.create,
    addClone: obs.create,
  });
  expect(result).toEqual({ failedScenes: ["BRB"] });
  expect(obs.scenes()).toEqual(["_alerts", "IRL", "Starting soon"]);
});

test("adds no copies when the alert itself is refused", async () => {
  const obs = fakeObs();
  await obs.create("_alerts", "Alerts");
  await expect(
    addAlertSource({ sourceName: "Alerts", url: "https://widgets.test", scenes: ["IRL"], addSource: obs.create, addClone: obs.create }),
  ).rejects.toThrow("already exists");
  expect(obs.scenes()).toEqual(["_alerts"]);
});

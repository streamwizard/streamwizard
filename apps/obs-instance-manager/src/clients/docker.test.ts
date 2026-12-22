import { test, expect, afterEach } from "bun:test";
import { docker, stopContainer } from "./docker";

// stopContainer only talks to docker.getContainer(id).stop(); stub that.
const realGetContainer = docker.getContainer.bind(docker);
afterEach(() => {
  docker.getContainer = realGetContainer;
});

function stopFails(statusCode: number) {
  docker.getContainer = (() => ({
    stop: async () => {
      throw Object.assign(new Error(`(HTTP code ${statusCode})`), { statusCode });
    },
  })) as unknown as typeof docker.getContainer;
}

test("304 already stopped counts as stopped", async () => {
  stopFails(304);
  await expect(stopContainer("c1")).resolves.toBeUndefined();
});

test("404 already gone counts as stopped", async () => {
  stopFails(404);
  await expect(stopContainer("c1")).resolves.toBeUndefined();
});

test("other Docker errors still throw", async () => {
  stopFails(500);
  await expect(stopContainer("c1")).rejects.toThrow("(HTTP code 500)");
});

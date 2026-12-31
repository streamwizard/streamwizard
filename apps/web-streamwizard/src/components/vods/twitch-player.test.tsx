import { afterAll, afterEach, expect, test } from "bun:test";
import { act } from "react";
import { installDom } from "../../../test/dom";

const dom = await installDom();
const { TwitchPlayerComponent } = await import("./twitch-player");

const made: string[] = [];
class Player {
  constructor(id: string) {
    made.push(id);
  }
  setVolume() {}
  addEventListener() {}
}
const script = () => document.querySelector("script[data-nscript]");

afterEach(() => dom.unmount());
afterAll(() => dom.restore());

test("the player is made once its script has loaded, and right away when a later page finds it loaded", async () => {
  await dom.show(<TwitchPlayerComponent key="a" id="a" video="1" />);
  for (let tries = 0; tries < 400 && !script(); tries++) await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
  expect(made).toEqual([]);

  Object.assign(window, { Twitch: { Player } });
  await act(async () => void script()!.dispatchEvent(new Event("load")));
  expect(made).toEqual(["a"]);

  await dom.show(<TwitchPlayerComponent key="b" id="b" video="2" />);
  expect(made).toEqual(["a", "b"]);
});

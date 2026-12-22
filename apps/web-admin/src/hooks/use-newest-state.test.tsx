import { afterAll, afterEach, expect, test } from "bun:test";
import { act, useEffect } from "react";
import { installDom } from "@/lib/test-dom";
import { useNewestState } from "./use-newest-state";

const dom = await installDom();
afterEach(dom.unmount);
afterAll(dom.restore);

let state: ReturnType<typeof useNewestState<string>>;
function Text() {
  const current = useNewestState("a");
  useEffect(() => {
    state = current;
  });
  return <p>{current[0]}</p>;
}

test("the newest value is there before it is on screen, also after several changes at once", async () => {
  await dom.render(<Text />);
  await act(async () => {
    const [, change, newest] = state;
    change((text) => `${text}b`);
    change((text) => `${text}c`);
    expect([newest(), dom.text()]).toEqual(["abc", "a"]);
    change("d");
    expect(newest()).toBe("d");
  });
  expect(dom.text()).toBe("d");
});

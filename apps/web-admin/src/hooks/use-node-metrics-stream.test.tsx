import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { installDom } from "@/lib/test-dom";

const dom = await installDom();
spyOn(await import("@repo/obs-web"), "mintWsUrl").mockResolvedValue("wss://node.test/admin/metrics/stream");
const { useNodeMetricsStream } = await import("./use-node-metrics-stream");
const { NotUpToDate } = await import("@/components/layout/not-up-to-date");

class FakeSocket extends EventTarget {
  static last: FakeSocket;
  constructor() {
    super();
    FakeSocket.last = this;
  }
  close() {}
  say(message: unknown) {
    return act(async () => void this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) })));
  }
}
const realWebSocket = globalThis.WebSocket;
beforeAll(() => void Object.assign(globalThis, { WebSocket: FakeSocket }));
afterAll(async () => {
  await dom.unmount();
  Object.assign(globalThis, { WebSocket: realWebSocket });
  mock.restore();
  await dom.restore();
});

function Status() {
  const { status, latest } = useNodeMetricsStream("node-1", "linked", "https://node.test");
  return `${status} ${latest?.timestamp ?? "nothing"} `;
}

test("a node that answers but doesn't measure isn't live", async () => {
  await dom.render(
    <>
      <Status />
      <NotUpToDate />
    </>,
  );
  await dom.until(() => FakeSocket.last !== undefined);
  await FakeSocket.last.say({ type: "session_keepalive" });
  const measured = (timestamp: string) => FakeSocket.last.say({ type: "notification", payload: { timestamp, host: {}, containers: {} } });
  await measured("first");
  expect(dom.text()).toBe("live first ");

  await FakeSocket.last.say({ type: "session_keepalive" });
  expect(dom.text()).toBe("behind first Not up to date");

  await measured("second");
  expect(dom.text()).toBe("live second ");
});

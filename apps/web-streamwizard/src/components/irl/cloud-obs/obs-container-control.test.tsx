import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { deriveObsFlowState } from "@/components/shared/obs/obs-flow-state";
import { ObsContainerControl, ObsStreamControl } from "./obs-container-control";

const noop = () => {};

const streamButton = (props: { canInteract: boolean; isStreaming: boolean }) =>
  renderToStaticMarkup(<ObsStreamControl {...props} toggling={false} onToggle={noop} />);

const containerButton = (props: { canInteract: boolean; containerStatus: "running" | "stopped"; startBlocked?: boolean }) =>
  renderToStaticMarkup(
    <ObsContainerControl
      {...props}
      flow={deriveObsFlowState({
        containerStatus: props.containerStatus,
        launching: false,
        togglingContainer: false,
        obsStatus: "closed",
        obsHasTimedOut: false,
        obsIsAutoRetrying: false,
        justStarted: false,
        loadingAddress: false,
        stopReason: null,
        transition: null,
      })}
      obsStatus="closed"
      instanceId="i-1"
      apiUrl="https://node.example"
      launching={false}
      launchError={null}
      loadFailed={false}
      togglingContainer={false}
      onLaunch={noop}
      onToggleContainer={noop}
    />,
  );

const isDisabled = (html: string) => html.includes('disabled=""');

test("with a payment overdue a stream and a container can be stopped, not started", () => {
  const canInteract = false;
  const [end, goLive] = [true, false].map((isStreaming) => streamButton({ canInteract, isStreaming }));
  expect([end!.includes("Stop stream"), isDisabled(end!)]).toEqual([true, false]);
  expect([goLive!.includes("Go live"), isDisabled(goLive!)]).toEqual([true, true]);

  const stop = containerButton({ canInteract, containerStatus: "running" });
  const start = containerButton({ canInteract, containerStatus: "stopped" });
  expect([stop.includes("Stop container"), isDisabled(stop)]).toEqual([true, false]);
  expect([start.includes("Start container"), isDisabled(start)]).toEqual([true, true]);
});

test("with a plan both work, except a start that waits for Twitch", () => {
  const canInteract = true;
  for (const isStreaming of [true, false]) expect(isDisabled(streamButton({ canInteract, isStreaming }))).toBe(false);
  for (const containerStatus of ["running", "stopped"] as const) expect(isDisabled(containerButton({ canInteract, containerStatus }))).toBe(false);
  expect(isDisabled(containerButton({ canInteract, containerStatus: "stopped", startBlocked: true }))).toBe(true);
  expect(isDisabled(containerButton({ canInteract, containerStatus: "running", startBlocked: true }))).toBe(false);
});

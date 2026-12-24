/**
 * Turns "what the container is doing" plus "what the OBS socket is doing" into
 * the handful of booleans the dashboard and the deck render from, so both show
 * the same state. Pure — every input is passed in, so the phase logic can be
 * read (and corrected) in one place.
 */

export type ContainerStatus = "running" | "stopped" | "unknown";

export interface ObsFlowInput {
  containerStatus: ContainerStatus;
  launching: boolean;
  togglingContainer: boolean;
  obsStatus: "closed" | "connecting" | "open";
  obsHasTimedOut: boolean;
  obsIsAutoRetrying: boolean;
  /** The box was started while this page was open, here or elsewhere, and OBS hasn't answered since. */
  justStarted: boolean;
  /** The address and password to dial OBS with are still being fetched. */
  loadingAddress: boolean;
  /** Why the container last stopped, from the lifecycle feed. */
  stopReason: string | null;
  /** Transitional lifecycle state driven by another device or an admin. */
  transition: "starting" | "stopping" | null;
}

export interface ObsFlowState {
  /** Server action in flight for a *start* — the box isn't up yet. */
  isProvisioning: boolean;
  /** Container just started, OBS websocket still connecting or retrying. */
  isBooting: boolean;
  inLaunchFlow: boolean;
  /**
   * The same wait for a container that was already running: a page that just
   * loaded, a phone that woke up. OBS isn't starting, only the connection is.
   */
  isReconnecting: boolean;
  /** Container is up, but the connection dropped and nothing is dialing. */
  connectionLost: boolean;
  /** Container is up but OBS never answered within the retry budget. */
  hasTimedOut: boolean;
  /**
   * Whether to show the idle "offline" state (with a Start button) rather than
   * the booting loader. Only true once we *know* the box is stopped and nothing
   * is launching, or after a boot timeout — anything else (initial lookup still
   * resolving, launch in flight, socket connecting) is a loading state, so a
   * refresh doesn't flash "offline" before we know the real status.
   */
  stripIsOffline: boolean;
  crashed: boolean;
  /** A deliberate stop from elsewhere, so the UI reads "Stopping…". */
  isStopping: boolean;
  /** A start from elsewhere; the local actor sees `inLaunchFlow` instead. */
  externalStarting: boolean;
}

export function deriveObsFlowState(input: ObsFlowInput): ObsFlowState {
  const {
    containerStatus,
    launching,
    togglingContainer,
    obsStatus,
    obsHasTimedOut,
    obsIsAutoRetrying,
    justStarted,
    loadingAddress,
    stopReason,
    transition,
  } = input;

  const isProvisioning = launching || (togglingContainer && containerStatus !== "running");
  const isWaiting = !isProvisioning && containerStatus === "running" && obsStatus !== "open" && !obsHasTimedOut;
  const isDialing = isWaiting && (obsStatus === "connecting" || obsIsAutoRetrying || loadingAddress);
  const isBooting = isDialing && justStarted;
  const inLaunchFlow = isProvisioning || isBooting;
  const hasTimedOut = containerStatus === "running" && obsHasTimedOut && obsStatus !== "open";
  const isStopping = transition === "stopping" && obsStatus !== "open";

  return {
    isProvisioning,
    isBooting,
    inLaunchFlow,
    isReconnecting: isDialing && !justStarted,
    connectionLost: isWaiting && !isDialing && !isStopping,
    hasTimedOut,
    stripIsOffline: hasTimedOut || (containerStatus === "stopped" && !isProvisioning),
    crashed: containerStatus === "stopped" && stopReason === "crashed",
    isStopping,
    externalStarting: transition === "starting" && !inLaunchFlow && obsStatus !== "open",
  };
}

/** A request OBS refused. `code` is its obs-websocket request status. */
export class ObsRequestError extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
  }
}

// obs-websocket request statuses.
const OUTPUT_RUNNING = 500;
const OUTPUT_NOT_RUNNING = 501;

/**
 * Asks OBS to be live or not, instead of to switch. A second press, or one
 * that another device was ahead of, then changes nothing: OBS answers that the
 * stream already is what was asked, which counts as done.
 */
export async function requestStreamState(request: (requestType: string) => Promise<unknown>, live: boolean): Promise<void> {
  try {
    await request(live ? "StartStream" : "StopStream");
  } catch (err) {
    if (err instanceof ObsRequestError && err.code === (live ? OUTPUT_RUNNING : OUTPUT_NOT_RUNNING)) return;
    throw err;
  }
}

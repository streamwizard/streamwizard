import { sweepCredentials } from "./revoke";

const SWEEP_INTERVAL_MS = 60_000;

/** Once a minute: close sockets whose overlay key was reset, whose scene is
 *  gone or whose user signed out. One query per 100 overlays or sign-ins. */
export function startRevokeSweep(): ReturnType<typeof setInterval> {
  return setInterval(() => {
    void sweepCredentials().then((closed) => {
      if (closed > 0) console.log(`[revoke] sweep closed ${closed} stale socket(s)`);
    });
  }, SWEEP_INTERVAL_MS);
}

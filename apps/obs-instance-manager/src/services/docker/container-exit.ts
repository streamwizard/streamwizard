import { docker } from "@/clients/docker";
import { log } from "@/utils/logger";

export interface ContainerExit {
  exitCode: number;
  /** When it exited, in ms. */
  diedAt: number;
}

// For a container that was removed: nothing recorded how it exited.
export const UNKNOWN_EXIT_CODE = -1;

// 0 = clean exit, 143 = SIGTERM (docker stop), both are normal stops.
export function isNormalExit(exitCode: number): boolean {
  return exitCode === 0 || exitCode === 143;
}

// How a container that no longer runs exited. Null while it runs, and when
// Docker can't say.
export async function getContainerExit(containerId: string): Promise<ContainerExit | null> {
  try {
    const { State } = await docker.getContainer(containerId).inspect();
    return State.Running ? null : { exitCode: State.ExitCode, diedAt: Date.parse(State.FinishedAt) };
  } catch (err: any) {
    if (err?.statusCode === 404) return { exitCode: UNKNOWN_EXIT_CODE, diedAt: Date.now() };
    log("error", "container inspect failed", { containerId, error: err?.message ?? String(err) });
    return null;
  }
}

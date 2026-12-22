import { rmSync } from "node:fs";
import path from "node:path";
import { RUN_DIR } from "./env";
import { startAdmin, startSite } from "./servers";

/** The site and the admin run for as long as the tests do. */
export default async function globalSetup() {
  rmSync(path.join(RUN_DIR, "logs"), { recursive: true, force: true });
  const servers = await Promise.allSettled([startSite(), startAdmin()]);
  const stop = async () => {
    for (const server of servers) if (server.status === "fulfilled") await server.value.stop();
  };
  const failed = servers.find((server) => server.status === "rejected");
  if (failed) {
    await stop();
    throw failed.reason;
  }
  return stop;
}

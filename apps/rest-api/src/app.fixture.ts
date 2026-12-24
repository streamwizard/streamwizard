/**
 * The whole app on a free port, with the Twitch events faked, for app.*.test.ts.
 * Run it as its own process: the test files replace modules for the entire run,
 * so an app loaded next to them would get their fakes. Prints its URL.
 */
import { createApp } from "@/app";
import { handlers } from "@/modules/eventsub/registry";

handlers.processTwitchEvent = async () => "done";

const server = Bun.serve({ port: 0, fetch: createApp(() => []).fetch });
process.stdout.write(`listening on ${server.url}\n`);

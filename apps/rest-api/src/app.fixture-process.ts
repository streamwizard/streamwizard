import { FIXTURE_ENV } from "@/app.fixture-env";

/** Starts app.fixture.ts as its own process, for app.*.test.ts. */

export interface AppProcess {
  url: URL;
  stop: () => void;
}

export async function startApp(): Promise<AppProcess> {
  const app = Bun.spawn([process.execPath, `${import.meta.dir}/app.fixture.ts`], {
    cwd: `${import.meta.dir}/..`,
    env: { PATH: process.env.PATH, ...FIXTURE_ENV },
    stdout: "pipe",
    stderr: "inherit",
  });
  const reader = app.stdout.pipeThrough(new TextDecoderStream()).getReader();
  let output = "";
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    output += part.value;
    const line = /listening on (\S+)\n/.exec(output);
    if (line) return { url: new URL(line[1]!), stop: () => app.kill() };
  }
  throw new Error(`The app didn't start:\n${output}`);
}

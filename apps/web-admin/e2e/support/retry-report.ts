import { appendFileSync } from "node:fs";
import type { FullConfig, Reporter, Suite } from "@playwright/test/reporter";
import { STEP_SUMMARY } from "./env";

/** Names the tests that only passed on their second try, in the log and on the page of the run. */
export default class RetryReport implements Reporter {
  #suite: Suite | undefined;

  onBegin(_config: FullConfig, suite: Suite) {
    this.#suite = suite;
  }

  onEnd() {
    const flaky = this.#suite?.allTests().filter((test) => test.outcome() === "flaky") ?? [];
    const lines = flaky.length > 0 ? ["Needed a retry:", ...flaky.map((test) => `- ${test.title}`)] : ["No test needed a retry."];
    console.log(`\n${lines.join("\n")}`);
    if (STEP_SUMMARY) appendFileSync(STEP_SUMMARY, `### CMS browser tests\n\n${lines.join("\n")}\n`);
  }

  printsToStdio() {
    return false;
  }
}

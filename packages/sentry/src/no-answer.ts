/** What fetch throws when a request gets no answer, per browser engine. */
const NO_ANSWER = /failed to fetch|networkerror when attempting|load failed/i;
/** What Next.js throws when something other than the app answered, such as a proxy during a restart. */
const WRONG_ANSWER = /unexpected response was received from the server/i;

/**
 * True when a server action failed because the app never answered: no
 * connection, a server that is restarting. Nothing to report.
 */
export function gotNoAnswer(error: unknown): boolean {
  const message = error instanceof Error ? error.message : "";
  return NO_ANSWER.test(message) || WRONG_ANSWER.test(message);
}

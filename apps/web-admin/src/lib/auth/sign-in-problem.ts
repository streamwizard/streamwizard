// Why the server refused a request, in words for the person who made it. A
// refused server action gets the message as its whole answer (src/proxy.ts),
// and Next rejects the action's promise with it, so the page can tell a lost
// sign-in from a failed save. Safe to import in client components.

export const SIGN_IN_PROBLEMS = {
  "signed-out": { status: 401, message: "You're signed out. Sign in again to carry on." },
  verify: { status: 403, message: "Your sign-in needs a code from your authenticator app." },
  "no-access": { status: 403, message: "This account doesn't have admin access." },
  unavailable: { status: 503, message: "Can't check your sign-in right now. Try again in a minute." },
} as const satisfies Record<string, { status: number; message: string }>;

export type SignInProblem = keyof typeof SIGN_IN_PROBLEMS;

/** What assertAdmin says when the proxy let a request through and the action still refused it. */
const ACTION_REFUSALS = new Map<string, SignInProblem>([
  ["Not signed in", "signed-out"],
  ["Verification required", "verify"],
  ["Not authorized", "no-access"],
]);

/** The sign-in problem behind a failed action: what it threw, or the `error` text it returned. Null when it is something else. */
export function signInProblemOf(failure: unknown): SignInProblem | null {
  const text = failure instanceof Error ? failure.message : failure;
  if (typeof text !== "string") return null;
  const problems = Object.keys(SIGN_IN_PROBLEMS) as SignInProblem[];
  return problems.find((problem) => SIGN_IN_PROBLEMS[problem].message === text) ?? ACTION_REFUSALS.get(text) ?? null;
}

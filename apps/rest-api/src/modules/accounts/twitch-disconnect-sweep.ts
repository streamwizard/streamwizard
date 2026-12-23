import type { DeleteAccountStatus } from "@repo/supabase/queries/accounts/deletion";
import type { TwitchDisconnect } from "@repo/supabase/queries/users/twitch-disconnects";

/**
 * A user who disconnects StreamWizard on Twitch gets an email and WAIT_DAYS to
 * come back; then the account goes, with the same clean-up as a self-service
 * deletion. Signing in again at any moment before that keeps everything.
 *
 * The days start when the email provider accepted the email. No address or a
 * failed send means no deletion. Twitch is asked whether the login is really
 * gone before the email and again right before the deletion, so an account
 * that still works is never told or deleted. One run tries at most
 * MAX_DELETIONS_PER_RUN deletions. twitch-disconnects.ts wires the real
 * services and says when it runs.
 */
export const WAIT_DAYS = 7;
export const MAX_DELETIONS_PER_RUN = 25;
const DAY_MS = 24 * 60 * 60 * 1000;
const LIST_LIMIT = 1000;

export interface TwitchDisconnectDeps {
  now: () => Date;
  list: (limit: number) => Promise<TwitchDisconnect[]>;
  hasSignedInSince: (userId: string, since: Date) => Promise<boolean>;
  /** No sign-in since, and Twitch refuses the login. */
  isStillDisconnected: (userId: string, since: Date) => Promise<boolean>;
  clear: (disconnect: TwitchDisconnect) => Promise<void>;
  getEmail: (userId: string) => Promise<string | null>;
  /** Resolves only when the email provider accepted the email. */
  sendNotice: (notice: { userId: string; to: string; disconnectedAt: string; deletionDueAt: Date }) => Promise<void>;
  /** Records the accepted email. False when the disconnect is gone or a newer one took its place. */
  confirmNotice: (disconnect: TwitchDisconnect, notifiedAt: Date, deletionDueAt: Date) => Promise<boolean>;
  /** Must ask `stillDue` right before the first step that can't be undone. */
  deleteAccount: (userId: string, stillDue: () => Promise<boolean>) => Promise<{ status: DeleteAccountStatus }>;
  report: (error: unknown, context: string, extra?: Record<string, unknown>) => void;
}

export interface TwitchDisconnectSweepResult {
  notified: number;
  /** Came back, or never really gone. */
  kept: number;
  deleted: number;
  failed: number;
}

export function createTwitchDisconnectSweep(deps: TwitchDisconnectDeps) {
  /** One pass. A failed account is reported and tried again on the next pass. `signal` ends it between accounts. */
  async function sweep(signal?: AbortSignal): Promise<TwitchDisconnectSweepResult> {
    const result: TwitchDisconnectSweepResult = { notified: 0, kept: 0, deleted: 0, failed: 0 };
    let attempts = 0;
    let capped = false;

    async function keep(disconnect: TwitchDisconnect): Promise<void> {
      await deps.clear(disconnect);
      result.kept++;
    }

    async function notify(disconnect: TwitchDisconnect): Promise<void> {
      const { userId, disconnectedAt } = disconnect;
      const to = await deps.getEmail(userId);
      // Nobody to tell, so nothing may happen to the account. Before Twitch is
      // asked: this row comes back every hour, and a refused login is logged.
      if (!to) return;
      if (!(await deps.isStillDisconnected(userId, new Date(disconnectedAt)))) return keep(disconnect);
      const now = deps.now();
      const deletionDueAt = new Date(now.getTime() + WAIT_DAYS * DAY_MS);
      await deps.sendNotice({ userId, to, disconnectedAt, deletionDueAt });
      if (await deps.confirmNotice(disconnect, now, deletionDueAt)) result.notified++;
    }

    async function remove(disconnect: TwitchDisconnect): Promise<void> {
      if (attempts >= MAX_DELETIONS_PER_RUN) {
        capped = true;
        return;
      }
      // Counted before it runs: a deletion that fails halfway counts too.
      attempts++;
      const { status } = await deps.deleteAccount(disconnect.userId, () =>
        deps.isStillDisconnected(disconnect.userId, new Date(disconnect.disconnectedAt)),
      );
      if (status === "deleted") {
        result.deleted++;
        return;
      }
      // Nothing was deleted, so it doesn't use up the run's limit.
      attempts--;
      if (status === "no_longer_due") await keep(disconnect);
    }

    for (const disconnect of await deps.list(LIST_LIMIT)) {
      if (signal?.aborted) break;
      try {
        if (await deps.hasSignedInSince(disconnect.userId, new Date(disconnect.disconnectedAt))) await keep(disconnect);
        else if (!disconnect.deletionDueAt) await notify(disconnect);
        else if (Date.parse(disconnect.deletionDueAt) <= deps.now().getTime()) await remove(disconnect);
      } catch (error) {
        deps.report(error, "twitch-disconnects: account", { userId: disconnect.userId });
        result.failed++;
      }
    }
    if (capped) {
      deps.report(
        new Error(`twitch-disconnects: deletion cap of ${MAX_DELETIONS_PER_RUN} hit, the rest waits for the next run`),
        "twitch-disconnects: cap",
      );
    }
    return result;
  }

  return { sweep };
}

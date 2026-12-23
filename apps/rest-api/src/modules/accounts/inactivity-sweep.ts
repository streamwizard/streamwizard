import type { InactiveAccount } from "@repo/supabase/queries/users/inactive-accounts";
import type { DeleteAccountStatus } from "@repo/supabase/queries/accounts/deletion";

/**
 * Storage limitation (GDPR Art. 5(1)(e)): an account with no activity for
 * INACTIVE_MONTHS is deleted, with the same clean-up as a self-service
 * deletion. NOTICE_DAYS before that it gets a warning email; signing in (or
 * streaming with StreamWizard) in between clears the warning. What counts as
 * activity is defined in SQL (account_last_activity). jobs/inactive-accounts.ts
 * wires the real services.
 *
 * A warning only counts once the email provider accepted it, and the
 * NOTICE_DAYS start there. No email address, a failed send or a run that
 * stopped halfway means no warning, so no deletion. Right before each deletion
 * the database is asked again (isStillDue). Accounts with a paid or granted
 * plan are left alone. One run tries at most MAX_DELETIONS_PER_RUN deletions:
 * a bug in the activity query should stop at a report, not empty the user table.
 */
export const INACTIVE_MONTHS = 24;
export const NOTICE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_DELETIONS_PER_RUN = 25;
const LIST_LIMIT = 2000;

const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;
const FIRST_SWEEP_DELAY_MS = 5 * 60 * 1000;

export function addMonths(date: Date, months: number): Date {
  const result = new Date(date);
  result.setUTCMonth(result.getUTCMonth() + months);
  return result;
}

export interface InactiveAccountsDeps {
  now: () => Date;
  clearStaleWarnings: () => Promise<number>;
  listInactive: (inactiveBefore: Date, limit: number) => Promise<InactiveAccount[]>;
  claimWarning: (userId: string) => Promise<boolean>;
  /** Records the accepted email. False when the claim is gone. */
  confirmWarning: (userId: string, deletionDueAt: Date) => Promise<boolean>;
  releaseWarning: (userId: string) => Promise<void>;
  /** Resolves only when the email provider accepted the email. */
  sendWarning: (account: { userId: string; email: string; lastActiveAt: Date; deletionDueAt: Date }) => Promise<void>;
  isStillDue: (userId: string, inactiveBefore: Date) => Promise<boolean>;
  /** Must ask `stillDue` right before the first step that can't be undone. */
  deleteAccount: (userId: string, stillDue: () => Promise<boolean>) => Promise<{ status: DeleteAccountStatus }>;
  report: (error: unknown, context: string, extra?: Record<string, unknown>) => void;
}

export interface InactiveSweepResult {
  warned: number;
  deleted: number;
  skipped: number;
  failed: number;
}

export function createInactivitySweep(deps: InactiveAccountsDeps) {
  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight: Promise<InactiveSweepResult> | null = null;

  async function warn(account: InactiveAccount, now: Date, result: InactiveSweepResult): Promise<void> {
    // Nobody to warn, so nothing may happen to the account.
    const email = account.email?.trim();
    if (!email) {
      result.skipped++;
      return;
    }
    const lastActiveAt = new Date(account.lastActiveAt);
    // Never less than the full notice, also for accounts already past 24 months.
    const due = addMonths(lastActiveAt, INACTIVE_MONTHS);
    const earliest = new Date(now.getTime() + NOTICE_DAYS * DAY_MS);
    const deletionDueAt = due > earliest ? due : earliest;

    // Claimed first, so a second run (or a second replica) never mails twice.
    // The claim is not a warning yet: confirmWarning makes it one.
    if (!(await deps.claimWarning(account.userId))) return;
    try {
      await deps.sendWarning({ userId: account.userId, email, lastActiveAt, deletionDueAt });
    } catch (error) {
      // No email, no warning: the next run tries again.
      deps.report(error, "inactive-accounts: warning email", { userId: account.userId });
      result.failed++;
      await deps.releaseWarning(account.userId);
      return;
    }
    if (!(await deps.confirmWarning(account.userId, deletionDueAt))) {
      throw new Error("The warning was sent but its claim is gone");
    }
    result.warned++;
  }

  async function sweep(): Promise<InactiveSweepResult> {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const result: InactiveSweepResult = { warned: 0, deleted: 0, skipped: 0, failed: 0 };
      const now = deps.now();
      await deps.clearStaleWarnings();
      // Everyone whose warning is due: last active before (now + notice) - 24 months.
      const inactiveBefore = addMonths(new Date(now.getTime() + NOTICE_DAYS * DAY_MS), -INACTIVE_MONTHS);
      const accounts = await deps.listInactive(inactiveBefore, LIST_LIMIT);
      let attempts = 0;
      let capped = false;

      for (const account of accounts) {
        try {
          if (!account.warnedAt || !account.deletionDueAt) {
            await warn(account, now, result);
            continue;
          }
          const noticeEnds = new Date(account.warnedAt).getTime() + NOTICE_DAYS * DAY_MS;
          const due = Math.max(new Date(account.deletionDueAt).getTime(), noticeEnds);
          if (due > now.getTime()) continue;
          if (attempts >= MAX_DELETIONS_PER_RUN) {
            capped = true;
            continue;
          }
          // Counted before it runs: a deletion that fails halfway counts too.
          attempts++;
          const { status } = await deps.deleteAccount(account.userId, () =>
            deps.isStillDue(account.userId, addMonths(deps.now(), -INACTIVE_MONTHS)),
          );
          if (status === "deleted") result.deleted++;
          else if (status !== "not_found") {
            // Nothing was deleted, so it doesn't use up the run's limit.
            attempts--;
            result.skipped++;
          }
        } catch (error) {
          deps.report(error, "inactive-accounts: account", { userId: account.userId });
          result.failed++;
        }
      }
      if (capped) {
        deps.report(
          new Error(`inactive-accounts: deletion cap of ${MAX_DELETIONS_PER_RUN} hit, the rest waits for the next run`),
          "inactive-accounts: cap",
        );
      }
      return result;
    })().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  function start(): void {
    if (timer) return;
    const run = () =>
      sweep()
        .then((r) => {
          if (r.warned || r.deleted || r.skipped || r.failed) {
            console.log(`[inactive-accounts] warned ${r.warned}, deleted ${r.deleted}, skipped ${r.skipped}, failed ${r.failed}`);
          }
        })
        .catch((error) => deps.report(error, "inactive-accounts: sweep"));
    setTimeout(run, FIRST_SWEEP_DELAY_MS).unref?.();
    timer = setInterval(run, SWEEP_INTERVAL_MS);
    timer.unref?.();
  }

  function stop(): void {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { sweep, start, stop };
}


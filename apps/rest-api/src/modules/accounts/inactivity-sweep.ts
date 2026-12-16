import type { InactiveAccount } from "@repo/supabase/queries/users/inactive-accounts";
import type { DeleteAccountStatus } from "@/modules/accounts/account-deleter";

/**
 * Storage limitation (GDPR Art. 5(1)(e)): an account with no activity for
 * INACTIVE_MONTHS is deleted, with the same clean-up as a self-service
 * deletion. NOTICE_DAYS before that it gets a warning email; signing in (or
 * streaming with StreamWizard) in between clears the warning. What counts as
 * activity is defined in SQL (account_last_activity). jobs/inactive-accounts.ts
 * wires the real services.
 *
 * Nobody is deleted without a recorded warning at least NOTICE_DAYS old, and
 * a warning only stands once its email went out (or the account has no email
 * to send to). One run deletes at most MAX_DELETIONS_PER_RUN: a bug in
 * the activity query should stop at a report, not empty the user table.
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
  claimWarning: (userId: string, warning: { deletionDueAt: Date; emailSent: boolean }) => Promise<boolean>;
  releaseWarning: (userId: string) => Promise<void>;
  sendWarning: (account: { userId: string; email: string; lastActiveAt: Date; deletionDueAt: Date }) => Promise<void>;
  deleteAccount: (userId: string) => Promise<{ status: DeleteAccountStatus }>;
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
    const lastActiveAt = new Date(account.lastActiveAt);
    // Never less than the full notice, also for accounts already past 24 months.
    const due = addMonths(lastActiveAt, INACTIVE_MONTHS);
    const earliest = new Date(now.getTime() + NOTICE_DAYS * DAY_MS);
    const deletionDueAt = due > earliest ? due : earliest;
    const email = account.email?.trim() || null;

    // Claimed first, so a second run (or a second replica) never mails twice.
    if (!(await deps.claimWarning(account.userId, { deletionDueAt, emailSent: email !== null }))) return;
    if (email) {
      try {
        await deps.sendWarning({ userId: account.userId, email, lastActiveAt, deletionDueAt });
      } catch (error) {
        // No email, no warning: the next run tries again.
        deps.report(error, "inactive-accounts: warning email", { userId: account.userId });
        await deps.releaseWarning(account.userId);
        result.failed++;
        return;
      }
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
          if (result.deleted >= MAX_DELETIONS_PER_RUN) {
            capped = true;
            continue;
          }
          const { status } = await deps.deleteAccount(account.userId);
          if (status === "deleted") result.deleted++;
          else if (status === "skipped_active_obs") result.skipped++;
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


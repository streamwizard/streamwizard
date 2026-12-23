import { reportError } from "@repo/sentry";
import type { R2Storage } from "@repo/storage";
import { supabase } from "@repo/supabase";
import {
  listTicketsWithFilesToPurge,
  markTicketFilesPurged,
  ticketFilesPrefix,
  type TicketWithFilesToPurge,
} from "@repo/supabase/queries/tickets/purged-files";
import { createIntervalJob } from "@/lib/interval-job";
import { r2 } from "@/lib/r2";

/**
 * Deletes the image copies of Discord tickets whose conversation was purged.
 * The database purges a ticket 12 months after it closed
 * (purge_old_discord_ticket_transcripts, nightly) but can't reach the bucket,
 * so the files follow from here: the ticket's folder first, then the stamp on
 * the ticket. A folder that can't be deleted leaves the ticket unstamped, so
 * the next pass tries again.
 */

// The purge runs once a night. Four passes a day keep the files at most six
// hours behind it and retry a failed delete the same day.
const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;
const FIRST_SWEEP_DELAY_MS = 7 * 60 * 1000;
export const MAX_TICKETS_PER_SWEEP = 100;

export interface PurgedTicketFilesResult {
  tickets: number;
  files: number;
  failed: number;
}

export interface PurgedTicketFilesDeps {
  /** Up to `limit` purged tickets whose files are still in the bucket. */
  list: (limit: number) => Promise<TicketWithFilesToPurge[]>;
  /** Deletes every object under the prefix and returns how many there were. */
  deleteFolder: (prefix: string) => Promise<number>;
  markPurged: (ticketId: string) => Promise<void>;
}

export function createPurgedTicketFilesSweeper(deps: PurgedTicketFilesDeps) {
  async function removeFiles(signal: AbortSignal): Promise<PurgedTicketFilesResult> {
    const result: PurgedTicketFilesResult = { tickets: 0, files: 0, failed: 0 };
    for (const ticket of await deps.list(MAX_TICKETS_PER_SWEEP)) {
      if (signal.aborted) break; // the rest is for the next pass
      try {
        result.files += await deps.deleteFolder(ticketFilesPrefix(ticket.guild_id, ticket.id));
        await deps.markPurged(ticket.id);
        result.tickets += 1;
      } catch (error) {
        // One report per pass, not one per ticket: storage being down fails them all.
        if (result.failed === 0) reportError(error, "discord-ticket-files.remove", { ticketId: ticket.id });
        result.failed += 1;
      }
    }
    return result;
  }

  const job = createIntervalJob({
    name: "discord-ticket-files",
    firstDelayMs: FIRST_SWEEP_DELAY_MS,
    intervalMs: SWEEP_INTERVAL_MS,
    pass: removeFiles,
    onDone: ({ tickets, files, failed }) => {
      if (tickets || failed) console.log(`[discord-ticket-files] ${tickets} tickets, ${files} files removed, ${failed} failed`);
    },
    errorContext: "discord-ticket-files.sweep",
  });

  return { ...job, sweep: job.run };
}

function createLiveSweeper(storage: R2Storage) {
  return createPurgedTicketFilesSweeper({
    list: (limit) => listTicketsWithFilesToPurge(supabase, limit),
    deleteFolder: (prefix) => storage.deletePrefix(prefix),
    markPurged: (ticketId) => markTicketFilesPurged(supabase, ticketId),
  });
}

/** Null (off) unless the R2 env vars are set. */
export const purgedTicketFiles = r2 ? createLiveSweeper(r2) : null;

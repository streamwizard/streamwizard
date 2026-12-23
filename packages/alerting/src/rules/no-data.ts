/** Thrown by a rule that has no recent data to judge. Its alerts then keep the
 * state they had: missing numbers are not good news. Not reported as an error,
 * since the rules that watch the data itself (server.telegraf_silent,
 * supabase.scrape_silent) say so. */
export class NoDataError extends Error {
  constructor(what: string) {
    super(`No recent data: ${what}`);
    this.name = "NoDataError";
  }
}

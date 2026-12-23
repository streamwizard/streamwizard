import type { AlertEventInsert, AlertState } from "@repo/supabase/queries/alerts/alerts";

/** A rule that keeps flapping through a long outage must not grow this forever. */
const MAX_UNSAVED_EVENTS = 1000;

const rowKey = (row: Pick<AlertState, "rule_id" | "entity_id">) => `${row.rule_id} ${row.entity_id}`;

/**
 * What passes found out while the database could not be written: the rows they
 * changed and the history they made. The first pass that reaches the database
 * again continues from these rows and saves both.
 */
export class UnsavedChanges {
  private readonly rows = new Map<string, AlertState>();
  private events: AlertEventInsert[] = [];

  /** Events keep `now` as their time, since they are saved later. */
  add(rows: AlertState[], events: AlertEventInsert[], now: Date): void {
    for (const row of rows) this.rows.set(rowKey(row), row);
    const stamped = events.map((e) => ({ ...e, created_at: e.created_at ?? now.toISOString() }));
    this.events = [...this.events, ...stamped].slice(-MAX_UNSAVED_EVENTS);
  }

  /**
   * The saved rows with the unsaved ones over them. A silence always comes
   * from the database: only an admin sets or clears it. `startedBlind` means
   * these passes never saw the saved rows, so an alert that is open there but
   * not here has not resolved.
   */
  applyTo(saved: AlertState[], startedBlind: boolean): AlertState[] {
    const merged = new Map(saved.map((row) => [rowKey(row), row]));
    for (const [key, row] of this.rows) {
      const existing = merged.get(key);
      if (startedBlind && existing?.status === "firing" && row.status !== "firing") {
        this.rows.delete(key);
        continue;
      }
      const current = { ...row, id: existing?.id ?? row.id, silenced_until: existing?.silenced_until ?? null };
      this.rows.set(key, current);
      merged.set(key, current);
    }
    return [...merged.values()];
  }

  /** This pass's rows and events together with the ones still to save. */
  withPending(rows: AlertState[], events: AlertEventInsert[]): { states: AlertState[]; events: AlertEventInsert[] } {
    const states = new Map(this.rows);
    for (const row of rows) states.set(rowKey(row), row);
    return { states: [...states.values()], events: [...this.events, ...events] };
  }

  clear(): void {
    this.rows.clear();
    this.events = [];
  }
}

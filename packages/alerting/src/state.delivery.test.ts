import { describe, expect, test } from "bun:test";
import {
  applyDelivery,
  computeTransitions,
  MAX_LATE_MESSAGES_PER_PASS,
  NOTIFY_RETRY_INTERVAL_MS,
  RENOTIFY_INTERVAL_MS,
} from "./state";
import type { AlertState } from "@repo/supabase/queries/alerts/alerts";
import type { AlertRule, Severity } from "./types";

// What happens to an alert between "a message is due" and "somebody got it":
// failed deliveries are sent again on a later pass, delivered ones are not.

const TICK_MS = 15_000;
const START = Date.parse("2026-07-05T12:00:00Z");

const rule: AlertRule = { id: "r", title: "Rule", forTicks: 1, evaluate: async () => [] };

type PassInput = { breach?: Severity; delivers?: boolean; silencedUntil?: string | null; unknown?: boolean };

/** One rule and one entity over several passes, saving rows like the engine does. */
function simulate(forTicks = 1) {
  const simRule = { ...rule, forTicks };
  let row: AlertState | undefined;
  let now = START;

  return {
    row: () => row,
    now: () => now,
    advance(ms: number) {
      now += ms;
    },
    pass({ breach, delivers = true, silencedUntil, unknown = false }: PassInput) {
      if (row && silencedUntil !== undefined) row = { ...row, silenced_until: silencedUntil };
      const breaches = new Map(
        breach ? [["r", [{ entityId: "node-1", severity: breach, message: "CPU high" }]]] : [],
      );
      const result = computeTransitions("prod", row ? [row] : [], breaches, [simRule], new Date(now), new Set(unknown ? ["r"] : []));
      const failed = delivers ? [] : result.notifications.map((n) => ({ ruleId: n.ruleId, entityId: n.entityId }));
      const { states, events } = applyDelivery(result, failed);
      const saved = states[0];
      if (saved) {
        row = {
          id: "s1",
          rule_id: saved.rule_id,
          env: saved.env,
          entity_id: saved.entity_id ?? "",
          status: saved.status ?? "ok",
          severity: saved.severity ?? null,
          consecutive_breaches: saved.consecutive_breaches ?? 0,
          first_fired_at: saved.first_fired_at ?? null,
          last_notified_at: saved.last_notified_at ?? null,
          silenced_until: saved.silenced_until ?? null,
          notify_failed: saved.notify_failed ?? false,
          last_value: saved.last_value ?? null,
          message: saved.message ?? null,
          updated_at: new Date(now).toISOString(),
        };
      }
      now += TICK_MS;
      return { sent: result.notifications, events: events.map((e) => e.event_type) };
    },
  };
}

describe("an alert whose message reached no channel", () => {
  test("a warn is sent again after the retry interval, until it is delivered", () => {
    const sim = simulate();
    expect(sim.pass({ breach: "warn", delivers: false }).events).toEqual(["fired", "notify_failed"]);
    expect(sim.row()).toMatchObject({ status: "firing", notify_failed: true });

    // Too soon: nothing goes out, and the failure stays on record.
    expect(sim.pass({ breach: "warn" }).sent).toHaveLength(0);
    expect(sim.row()).toMatchObject({ notify_failed: true });

    sim.advance(NOTIFY_RETRY_INTERVAL_MS);
    const failedAgain = sim.pass({ breach: "warn", delivers: false });
    expect(failedAgain.sent).toEqual([
      expect.objectContaining({ kind: "renotified", severity: "warn", resend: true, firedAt: new Date(START).toISOString() }),
    ]);
    // Only the first failure goes into the history.
    expect(failedAgain.events).toEqual([]);

    sim.advance(NOTIFY_RETRY_INTERVAL_MS);
    const delivered = sim.pass({ breach: "warn" });
    expect(delivered.sent).toHaveLength(1);
    expect(delivered.events).toEqual(["renotified"]);
    expect(sim.row()).toMatchObject({ notify_failed: false });

    // Delivered once is enough for a warn.
    sim.advance(RENOTIFY_INTERVAL_MS);
    expect(sim.pass({ breach: "warn" }).sent).toHaveLength(0);
  });

  test("a crit does not wait for the 30 minute reminder", () => {
    const sim = simulate();
    sim.pass({ breach: "crit", delivers: false });
    sim.advance(NOTIFY_RETRY_INTERVAL_MS);
    expect(sim.pass({ breach: "crit" }).sent).toHaveLength(1);
    // Back to the normal cooldown once delivered.
    sim.advance(NOTIFY_RETRY_INTERVAL_MS);
    expect(sim.pass({ breach: "crit" }).sent).toHaveLength(0);
  });

  test("a failed warn to crit escalation is sent again as crit", () => {
    const sim = simulate();
    sim.pass({ breach: "warn" });
    expect(sim.pass({ breach: "crit", delivers: false }).events).toEqual(["fired", "notify_failed"]);
    sim.advance(NOTIFY_RETRY_INTERVAL_MS);
    expect(sim.pass({ breach: "crit" }).sent).toEqual([expect.objectContaining({ severity: "crit" })]);
  });

  test("a silence holds the message back, and it goes out when the silence ends", () => {
    const sim = simulate();
    sim.pass({ breach: "warn", delivers: false });
    sim.advance(NOTIFY_RETRY_INTERVAL_MS);
    const later = new Date(sim.now() + 60 * 60_000).toISOString();
    expect(sim.pass({ breach: "warn", silencedUntil: later }).sent).toHaveLength(0);
    expect(sim.pass({ breach: "warn", silencedUntil: null }).sent).toHaveLength(1);
  });

  // With a full interval between passes everything is due again on each one.
  test.each([
    { owed: "failed", delivers: true, betweenPasses: TICK_MS },
    { owed: "failed", delivers: false, betweenPasses: NOTIFY_RETRY_INTERVAL_MS },
    { owed: "unannounced", delivers: true, betweenPasses: TICK_MS },
    { owed: "unannounced", delivers: false, betweenPasses: NOTIFY_RETRY_INTERVAL_MS },
  ])("a pass sends only a few late messages, longest waiting first %p", ({ owed, delivers, betweenPasses }) => {
    const passes = [1, 2].map((n) => new Date(START + NOTIFY_RETRY_INTERVAL_MS + n * betweenPasses));
    const count = MAX_LATE_MESSAGES_PER_PASS + 1;
    let rows: AlertState[] = Array.from({ length: count }, (_, i) => ({
      id: `s${i}`,
      rule_id: "r",
      env: "prod",
      entity_id: `node-${i}`,
      status: "firing",
      severity: "warn",
      consecutive_breaches: 4,
      first_fired_at: new Date(START).toISOString(),
      last_notified_at: owed === "failed" ? new Date(START).toISOString() : null,
      silenced_until: null,
      notify_failed: owed === "failed",
      last_value: null,
      message: "CPU high",
      updated_at: new Date(START).toISOString(),
    }));
    const breaches = new Map([
      ["r", rows.map((r) => ({ entityId: r.entity_id, severity: "warn" as const, message: "CPU high" }))],
    ]);

    const sentPerPass = passes.map((now) => {
      const result = computeTransitions("prod", rows, breaches, [rule], now);
      const { states } = applyDelivery(result, delivers ? [] : result.notifications);
      rows = rows.map((r) => ({ ...r, ...states.find((s) => s.entity_id === r.entity_id) }) as AlertState);
      return result.notifications.map((n) => n.entityId);
    });

    expect(sentPerPass[0]).toHaveLength(MAX_LATE_MESSAGES_PER_PASS);
    expect(sentPerPass[1]).toHaveLength(delivers ? 1 : MAX_LATE_MESSAGES_PER_PASS);
    expect(new Set(sentPerPass.flat()).size).toBe(count);
  });
});

describe("while the rule of an alert can't be checked", () => {
  test("the alert stays as it was", () => {
    const sim = simulate();
    sim.pass({ breach: "crit" });
    const before = sim.row();
    sim.advance(RENOTIFY_INTERVAL_MS);
    expect(sim.pass({ unknown: true })).toEqual({ sent: [], events: [] });
    expect(sim.row()).toEqual(before);
  });

  test("a failed message is still sent again, with what is known of the alert", () => {
    const sim = simulate();
    sim.pass({ breach: "crit", delivers: false });
    expect(sim.pass({ unknown: true }).sent).toHaveLength(0);
    sim.advance(NOTIFY_RETRY_INTERVAL_MS);
    const { sent, events } = sim.pass({ unknown: true });
    expect(sent).toEqual([
      expect.objectContaining({ kind: "renotified", severity: "crit", message: "CPU high", resend: true }),
    ]);
    expect(events).toEqual(["renotified"]);
    expect(sim.row()).toMatchObject({ status: "firing", severity: "crit", notify_failed: false });
  });

  test("a failed resolved message is still sent again", () => {
    const sim = simulate();
    sim.pass({ breach: "crit" });
    sim.pass({ delivers: false });
    sim.advance(NOTIFY_RETRY_INTERVAL_MS);
    expect(sim.pass({ unknown: true }).sent).toEqual([expect.objectContaining({ kind: "resolved", severity: "crit" })]);
    expect(sim.row()).toMatchObject({ status: "ok", notify_failed: false });
  });

  test("an alert that started while silenced is still announced", () => {
    const sim = simulate(2);
    sim.pass({ breach: "warn" });
    sim.pass({ breach: "warn", silencedUntil: new Date(sim.now() + 60 * 60_000).toISOString() });
    expect(sim.pass({ unknown: true, silencedUntil: null }).events).toEqual(["renotified"]);
    expect(sim.pass({ unknown: true }).sent).toHaveLength(0);
  });
});

describe("a resolved message that reached no channel", () => {
  test("is sent again on the severity the alert fired with", () => {
    const sim = simulate();
    sim.pass({ breach: "crit" });
    expect(sim.pass({ delivers: false }).events).toEqual(["resolved", "notify_failed"]);
    expect(sim.row()).toMatchObject({ status: "ok", notify_failed: true, severity: "crit" });
    expect(sim.pass({}).sent).toHaveLength(0);

    sim.advance(NOTIFY_RETRY_INTERVAL_MS);
    const delivered = sim.pass({});
    expect(delivered.sent).toEqual([
      expect.objectContaining({
        kind: "resolved",
        severity: "crit",
        resend: true,
        message: "CPU high",
        firedAt: new Date(START).toISOString(),
      }),
    ]);
    expect(delivered.events).toEqual([]);
    expect(sim.row()).toMatchObject({ status: "ok", notify_failed: false, severity: null, first_fired_at: null });

    sim.advance(NOTIFY_RETRY_INTERVAL_MS);
    expect(sim.pass({}).sent).toHaveLength(0);
  });

  test("survives a short breach that never fires", () => {
    const sim = simulate(2);
    sim.pass({ breach: "crit" });
    sim.pass({ breach: "crit" });
    sim.pass({ delivers: false });
    sim.pass({ breach: "warn" });
    sim.pass({});
    expect(sim.row()).toMatchObject({ status: "ok", consecutive_breaches: 0, notify_failed: true, severity: "crit" });
    sim.advance(NOTIFY_RETRY_INTERVAL_MS);
    expect(sim.pass({}).sent).toEqual([expect.objectContaining({ kind: "resolved", severity: "crit" })]);
  });

  test("is dropped when the alert fires again", () => {
    const sim = simulate();
    sim.pass({ breach: "warn" });
    sim.pass({ delivers: false });
    expect(sim.pass({ breach: "warn" }).sent).toEqual([expect.objectContaining({ kind: "fired" })]);
    expect(sim.row()).toMatchObject({ status: "firing", notify_failed: false });
  });

  test("is dropped when the alert is silenced", () => {
    const sim = simulate();
    sim.pass({ breach: "warn" });
    sim.pass({ delivers: false });
    sim.advance(NOTIFY_RETRY_INTERVAL_MS);
    const later = new Date(sim.now() + 60 * 60_000).toISOString();
    expect(sim.pass({ silencedUntil: later }).sent).toHaveLength(0);
    expect(sim.row()).toMatchObject({ notify_failed: false });
  });

  test("an ok row without a severity owes nothing", () => {
    // Rows saved before the severity was kept.
    const sim = simulate();
    sim.pass({ breach: "warn" });
    sim.pass({ delivers: false });
    const row = { ...sim.row(), severity: null } as AlertState;
    const result = computeTransitions("prod", [row], new Map(), [rule], new Date(START + 24 * 60 * 60_000));
    expect(result.notifications).toHaveLength(0);
  });
});

describe("an alert that started while silenced", () => {
  test("a warn is announced once when the silence ends", () => {
    const sim = simulate(2);
    sim.pass({ breach: "warn" });
    const later = new Date(sim.now() + 60 * 60_000).toISOString();
    expect(sim.pass({ breach: "warn", silencedUntil: later }).events).toEqual(["silenced"]);

    const announced = sim.pass({ breach: "warn", silencedUntil: null });
    expect(announced.sent).toEqual([expect.objectContaining({ kind: "renotified", severity: "warn" })]);
    expect(announced.events).toEqual(["renotified"]);
    expect(sim.pass({ breach: "warn" }).sent).toHaveLength(0);
  });

  test("a message about an earlier incident does not count as the announcement", () => {
    const sim = simulate();
    sim.pass({ breach: "warn" });
    sim.pass({});
    const later = new Date(sim.now() + 60 * 60_000).toISOString();
    sim.pass({ breach: "warn", silencedUntil: later });
    expect(sim.pass({ breach: "warn", silencedUntil: null }).sent).toHaveLength(1);
  });
});

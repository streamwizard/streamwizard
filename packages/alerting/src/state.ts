import type { AlertState, AlertStateUpsert, AlertEventInsert } from "@repo/supabase/queries/alerts/alerts";
import type { AlertNotification, AlertRule, Breach, Env, Severity } from "./types";

// Pure state-transition core of the alert engine: given the previous
// alert_state rows and this tick's breaches, compute the rows to upsert, the
// history events to append, and the notifications to send. No I/O here so
// the fire/renotify/resolve/silence semantics are unit-testable.

// Delivery bookkeeping lives in two columns: last_notified_at is the last time
// a message was sent out, and notify_failed says that message reached no
// channel, so it is still owed. An owed "resolved" keeps the severity and
// first_fired_at of the alert on its ok row until it is delivered.

export const RENOTIFY_INTERVAL_MS = 30 * 60 * 1000;

/** Wait between two attempts at a message that reached no channel. */
export const NOTIFY_RETRY_INTERVAL_MS = 60 * 1000;

/** Late messages per pass: failed ones sent again, and alerts announced after
 * their silence ended. A channel that is down can take its full timeout for
 * each one, and a pass has to finish. The rest stay due. */
export const MAX_LATE_MESSAGES_PER_PASS = 3;

export interface TransitionResult {
  upserts: AlertStateUpsert[];
  events: AlertEventInsert[];
  notifications: AlertNotification[];
}

export interface FailedDelivery {
  ruleId: string;
  entityId: string;
}

function stateKey(ruleId: string, entityId: string): string {
  return `${ruleId}\u0000${entityId}`;
}

/** A firing alert nobody was told about, because it started while silenced. */
function isUnannounced(firing: AlertState): boolean {
  if (!firing.last_notified_at) return true;
  return !!firing.first_fired_at && new Date(firing.last_notified_at) < new Date(firing.first_fired_at);
}

/** An ok row whose "resolved" message still has to be delivered. */
function owesResolved(state: AlertState): boolean {
  return state.status === "ok" && state.notify_failed && state.severity !== null;
}

function isSilenced(state: AlertState | undefined, now: Date): boolean {
  return !!state?.silenced_until && new Date(state.silenced_until) > now;
}

/** Keys of the alerts whose late message goes out this pass, longest waiting
 * first. */
function pickLateMessages(prev: AlertState[], rules: AlertRule[], now: Date): Set<string> {
  const ruleIds = new Set(rules.map((r) => r.id));
  const isUnannouncedAlert = (s: AlertState) => s.status === "firing" && !s.notify_failed && isUnannounced(s);
  const waitingSince = (s: AlertState) => {
    const since = isUnannouncedAlert(s) ? s.first_fired_at : s.last_notified_at;
    return since ? new Date(since).getTime() : 0;
  };
  return new Set(
    prev
      .filter((s) => ruleIds.has(s.rule_id) && !isSilenced(s, now))
      .filter(
        (s) =>
          isUnannouncedAlert(s) ||
          (((s.status === "firing" && s.notify_failed) || owesResolved(s)) &&
            now.getTime() - waitingSince(s) >= NOTIFY_RETRY_INTERVAL_MS),
      )
      .sort((a, b) => waitingSince(a) - waitingSince(b))
      .slice(0, MAX_LATE_MESSAGES_PER_PASS)
      .map((s) => stateKey(s.rule_id, s.entity_id)),
  );
}

/** The row of an entity that isn't breaching. */
function okRow(existing: AlertState, env: Env, overrides: Partial<AlertStateUpsert> = {}): AlertStateUpsert {
  return {
    rule_id: existing.rule_id,
    env,
    entity_id: existing.entity_id,
    status: "ok",
    severity: null,
    consecutive_breaches: 0,
    first_fired_at: null,
    last_notified_at: existing.last_notified_at,
    silenced_until: existing.silenced_until,
    notify_failed: false,
    last_value: null,
    message: existing.message,
    ...overrides,
  };
}

function resolvedNotification(rule: AlertRule, existing: AlertState, env: Env): AlertNotification {
  return {
    kind: "resolved",
    ruleId: rule.id,
    ruleTitle: rule.title,
    env,
    entityId: existing.entity_id,
    severity: (existing.severity as Severity | null) ?? "warn",
    message: existing.message ?? rule.title,
    firedAt: existing.first_fired_at,
  };
}

/** What is known of a firing alert that can't be checked right now. */
function lastKnownBreach(rule: AlertRule, firing: AlertState): Breach {
  return {
    entityId: firing.entity_id,
    severity: (firing.severity as Severity | null) ?? "warn",
    value: firing.last_value ?? undefined,
    message: firing.message ?? rule.title,
  };
}

/** An alert without a breach resolves, so what could not be checked is named:
 * whole rules in `unknownRuleIds`, single entities of a rule in
 * `withoutDataByRule`. Those alerts keep the state they had, and only messages
 * still owed about them are sent. */
export function computeTransitions(
  env: Env,
  prev: AlertState[],
  breachesByRule: Map<string, Breach[]>,
  rules: AlertRule[],
  now: Date,
  unknownRuleIds: ReadonlySet<string> = new Set(),
  withoutDataByRule: ReadonlyMap<string, readonly string[]> = new Map(),
): TransitionResult {
  const upserts: AlertStateUpsert[] = [];
  const events: AlertEventInsert[] = [];
  const notifications: AlertNotification[] = [];

  const prevByKey = new Map(prev.map((s) => [stateKey(s.rule_id, s.entity_id), s]));
  const nowIso = now.toISOString();
  const lateKeys = pickLateMessages(prev, rules, now);

  for (const rule of rules) {
    const withoutData = new Set(withoutDataByRule.get(rule.id));
    const breaches = breachesByRule.get(rule.id) ?? [];
    const breachByEntity = new Map(breaches.map((b) => [b.entityId, b]));

    // Entities breaching now, plus entities with existing state for this rule
    // (needed to detect firing → ok resolution).
    const entityIds = new Set<string>(breachByEntity.keys());
    for (const s of prev) {
      if (s.rule_id === rule.id) entityIds.add(s.entity_id);
    }

    for (const entityId of entityIds) {
      const existing = prevByKey.get(stateKey(rule.id, entityId));
      const silenced = isSilenced(existing, now);
      const lateDue = lateKeys.has(stateKey(rule.id, entityId));
      const unknown = unknownRuleIds.has(rule.id) || (withoutData.has(entityId) && !breachByEntity.has(entityId));
      if (unknown && !lateDue) continue;
      const breach =
        unknown && existing?.status === "firing" ? lastKnownBreach(rule, existing) : breachByEntity.get(entityId);

      if (breach) {
        const wasFiring = existing?.status === "firing";
        const consecutive = (existing?.consecutive_breaches ?? 0) + 1;
        const shouldFire = !wasFiring && consecutive >= rule.forTicks;
        const escalated = wasFiring && existing?.severity === "warn" && breach.severity === "crit";
        const owed = existing?.notify_failed === true;
        const resend = wasFiring && owed && lateDue && !escalated;
        const renotifyDue =
          wasFiring &&
          !owed &&
          (lateDue ||
            (breach.severity === "crit" &&
              !isUnannounced(existing) &&
              !!existing.last_notified_at &&
              now.getTime() - new Date(existing.last_notified_at).getTime() >= RENOTIFY_INTERVAL_MS));

        const notifyKind = shouldFire || escalated ? "fired" : resend || renotifyDue ? "renotified" : null;
        const notify = notifyKind !== null && !silenced;
        // A streak that hasn't fired yet leaves an owed "resolved" in place.
        const keepsResolvedOwed = !!existing && owesResolved(existing) && !shouldFire;

        upserts.push({
          rule_id: rule.id,
          env,
          entity_id: entityId,
          status: wasFiring || shouldFire ? "firing" : "ok",
          severity: keepsResolvedOwed ? existing.severity : breach.severity,
          consecutive_breaches: consecutive,
          first_fired_at: wasFiring || keepsResolvedOwed ? existing?.first_fired_at : shouldFire ? nowIso : null,
          last_notified_at: notify ? nowIso : (existing?.last_notified_at ?? null),
          silenced_until: existing?.silenced_until ?? null,
          notify_failed: keepsResolvedOwed || (wasFiring && owed && !notify),
          last_value: breach.value ?? null,
          message: breach.message,
        });

        if (shouldFire || escalated) {
          events.push({
            rule_id: rule.id,
            env,
            entity_id: entityId,
            event_type: silenced ? "silenced" : "fired",
            severity: breach.severity,
            value: breach.value ?? null,
            message: breach.message,
          });
        } else if (notify && !resend) {
          events.push({
            rule_id: rule.id,
            env,
            entity_id: entityId,
            event_type: "renotified",
            severity: breach.severity,
            value: breach.value ?? null,
            message: breach.message,
          });
        }

        if (notify) {
          notifications.push({
            kind: notifyKind,
            ruleId: rule.id,
            ruleTitle: rule.title,
            env,
            entityId,
            severity: breach.severity,
            value: breach.value,
            message: breach.message,
            firedAt: wasFiring ? existing?.first_fired_at : nowIso,
            resend,
          });
        }
      } else if (existing) {
        if (existing.status === "firing") {
          // firing → ok: resolve and notify along the fired route.
          upserts.push(okRow(existing, env, silenced ? {} : { last_notified_at: nowIso }));
          events.push({
            rule_id: rule.id,
            env,
            entity_id: entityId,
            event_type: "resolved",
            severity: existing.severity,
            value: null,
            message: existing.message,
          });
          if (!silenced) notifications.push(resolvedNotification(rule, existing, env));
        } else if (owesResolved(existing) && silenced) {
          upserts.push(okRow(existing, env));
        } else if (owesResolved(existing) && lateDue) {
          upserts.push(okRow(existing, env, { last_notified_at: nowIso }));
          notifications.push({ ...resolvedNotification(rule, existing, env), resend: true });
        } else if (existing.consecutive_breaches > 0) {
          // Breach streak broken before it reached forTicks — reset quietly.
          upserts.push(
            okRow(
              existing,
              env,
              owesResolved(existing)
                ? { severity: existing.severity, first_fired_at: existing.first_fired_at, notify_failed: true }
                : {},
            ),
          );
        }
      }
    }
  }

  return { upserts, events, notifications };
}

/** Folds the outcome of dispatching a pass's notifications into its rows and
 * history events, ready to save. */
export function applyDelivery(
  { upserts, events, notifications }: TransitionResult,
  failed: FailedDelivery[],
): { states: AlertStateUpsert[]; events: AlertEventInsert[] } {
  const failedKeys = new Set(failed.map((f) => stateKey(f.ruleId, f.entityId)));
  const undelivered = new Map<string, AlertNotification>();
  const deliveryEvents: AlertEventInsert[] = [];

  for (const n of notifications) {
    const key = stateKey(n.ruleId, n.entityId);
    if (failedKeys.has(key)) {
      undelivered.set(key, n);
      // One history event per failure, not one per attempt.
      if (n.resend) continue;
      deliveryEvents.push({
        rule_id: n.ruleId,
        env: n.env,
        entity_id: n.entityId,
        event_type: "notify_failed",
        message: "Notification not delivered: all channels failed or none configured",
      });
    } else if (n.resend && n.kind !== "resolved") {
      deliveryEvents.push({
        rule_id: n.ruleId,
        env: n.env,
        entity_id: n.entityId,
        event_type: "renotified",
        severity: n.severity,
        value: n.value ?? null,
        message: n.message,
      });
    }
  }

  const states = upserts.map((row) => {
    const n = undelivered.get(stateKey(row.rule_id, row.entity_id ?? ""));
    return n ? { ...row, notify_failed: true, severity: n.severity, first_fired_at: n.firedAt ?? null } : row;
  });
  return { states, events: [...events, ...deliveryEvents] };
}

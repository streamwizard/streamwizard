import {
  computeBackupOverview,
  isSizeDrop,
  sizeDropText,
  type BackupEventGuest,
  type BackupEventLite,
  type BackupJobView,
  type BackupOverview,
  type BackupPollData,
  type BackupVm,
  type BackupVmIssueCode,
} from "@repo/backups";
import { listBackupEventsSince } from "@repo/supabase/queries/platform/backups";
import type { AlertRule, Breach, EnvContext, RuleOverrides, Severity } from "../types";
import { customRule } from "./builders";
import { NoDataError } from "./no-data";
import { guestEntityId, guestLabel, guests, isStreamwizardVm } from "./proxmox";
import {
  BACKUP_DATASTORE_CRIT_PCT,
  BACKUP_DATASTORE_WARN_PCT,
  BACKUP_SIZE_DROP_WARN_PCT,
  BACKUP_SOURCE_STALE_MIN,
  BACKUP_STALE_CRIT_HOURS,
  BACKUP_STALE_WARN_HOURS,
} from "./thresholds";

/**
 * Proxmox backup rules. rest-api's poller and
 * webhook receiver write backup_poll_state / backup_events; these rules read
 * them and reuse the same status function as the /backups page, so the page
 * and /alerts never disagree. No poll row at all means monitoring isn't set
 * up in this env, and every rule stays quiet.
 */

const EVENT_WINDOW_MS = 8 * 24 * 60 * 60 * 1000;

/**
 * The poll row and events only change on a poll (every 6 h, or a minute after
 * a webhook) or when a webhook arrives, but the engine ticks every 15 s.
 * Re-reading them each tick cost ~2-3 GB of Supabase egress a month, so the
 * raw rows are kept for 3 minutes per env. The overview itself is recomputed
 * every tick against ctx.now, so backup ages stay exact; new data can lag by
 * at most 3 minutes.
 */
const RAW_TTL_MS = 3 * 60 * 1000;

interface RawBackupState {
  poll: BackupPollData;
  events: BackupEventLite[];
}

const rawByEnv = new Map<string, { loadedAt: number; value: Promise<RawBackupState | null> }>();

/** Tests only: forget cached rows between cases. */
export function resetBackupRuleCache(): void {
  rawByEnv.clear();
}

async function loadRaw(ctx: EnvContext): Promise<RawBackupState | null> {
  const { data, error } = await ctx.supabase.from("backup_poll_state").select("data");
  if (error) throw new Error(`Couldn't load backup poll state: ${error.message}`);
  const poll = data.map((row) => row.data as unknown as BackupPollData).find((d) => d?.version === 1);
  if (!poll) return null;

  const rows = await listBackupEventsSince(ctx.supabase, new Date(ctx.now.getTime() - EVENT_WINDOW_MS).toISOString());
  const events = rows.map((row) => ({
    id: row.id,
    source: row.source,
    eventType: row.event_type,
    jobId: row.job_id,
    severity: row.severity,
    title: row.title,
    occurredAt: row.occurred_at,
    receivedAt: row.received_at,
    guests: (row.guests as BackupEventGuest[] | null) ?? null,
  }));
  return { poll, events };
}

function raw(ctx: EnvContext): Promise<RawBackupState | null> {
  const cached = rawByEnv.get(ctx.env);
  if (cached && ctx.now.getTime() - cached.loadedAt < RAW_TTL_MS) return cached.value;
  const value = loadRaw(ctx);
  rawByEnv.set(ctx.env, { loadedAt: ctx.now.getTime(), value });
  // A failed load must not be served for 3 minutes.
  value.catch(() => rawByEnv.delete(ctx.env));
  return value;
}

// Every rule in a tick shares one computed overview (the engine hands all
// rules the same ctx).
const overviewByTick = new WeakMap<EnvContext, Promise<BackupOverview | null>>();

function overview(ctx: EnvContext): Promise<BackupOverview | null> {
  let pending = overviewByTick.get(ctx);
  if (!pending) {
    pending = raw(ctx).then((r) => (r ? computeBackupOverview(r.poll, r.events, ctx.now) : null));
    overviewByTick.set(ctx, pending);
  }
  return pending;
}

/** The open VM alerts the backup data can't judge: it doesn't mention the VM, or the VM fails `known`. */
function vmsWithout(known: (vm: BackupVm) => boolean): NonNullable<AlertRule["withoutData"]> {
  return async (ctx, openEntityIds) => {
    const vms = (await overview(ctx))?.vms ?? [];
    return openEntityIds.filter((id) => !vms.some((vm) => String(vm.vmid) === id && known(vm)));
  };
}

/** Only a backup that is there can be fresh, complete or verified. */
const vmsWithoutBackup = vmsWithout((vm) => vm.ageSeconds !== null);

/** Our VMs (tagged in Proxmox), and whether a backup job has them. null: the poll can't tell. */
async function ourVms(ctx: EnvContext): Promise<{ entityId: string; label: string; inJob: boolean | null }[]> {
  const hosts = (await raw(ctx))?.poll.pve ?? {};
  return (await guests(ctx)).filter((g) => isStreamwizardVm(g.tags)).map((g) => {
    const jobs = hosts[g.nodename]?.data?.jobs;
    const listed = jobs?.some((j) => j.vmids.includes(g.vmid)) ?? false;
    // Which VMs a pool holds isn't read.
    const unknown = !jobs || jobs.some((j) => j.selection === "pool");
    return { entityId: guestEntityId(g), label: guestLabel(g), inJob: listed || (unknown ? null : false) };
  });
}

async function pbsJobs(ctx: EnvContext): Promise<BackupJobView[]> {
  const o = await overview(ctx);
  return o ? [...(o.jobs.gc ? [o.jobs.gc] : []), ...o.jobs.prune, ...o.jobs.verify] : [];
}

const vmLabel = (vm: { vmid: number; name: string | null }) => (vm.name ? `${vm.name} (${vm.vmid})` : `VM ${vm.vmid}`);

/** One breach per VM that has an issue with this code. */
function issueRule(id: string, title: string, code: BackupVmIssueCode, overrides: RuleOverrides, severity: Severity = "crit"): AlertRule {
  return customRule(
    {
      id,
      title,
      forTicks: 2,
      envs: ["prod"],
      async evaluate(ctx) {
        const o = await overview(ctx);
        if (!o) return [];
        // Every VM looks like it has no backup until PBS has answered once.
        if (code === "no_backups" && !o.usage) throw new NoDataError("Proxmox Backup Server");
        return o.vms.flatMap((vm) => {
          const issue = vm.issues.find((i) => i.code === code);
          return issue ? [{ entityId: String(vm.vmid), severity, message: `${vmLabel(vm)}: ${issue.message}` }] : [];
        });
      },
      // Whether a job is on has nothing to do with the backups that are left.
      withoutData: code === "job_disabled" ? vmsWithout(() => true) : vmsWithoutBackup,
    },
    overrides,
  );
}

export function backupRules(overrides: RuleOverrides): AlertRule[] {
  return [
    customRule(
      {
        id: "backup.vm_stale",
        title: "Backup too old",
        forTicks: 2,
        envs: ["prod"],
        warn: { default: BACKUP_STALE_WARN_HOURS, unit: "h", direction: "above" },
        crit: { default: BACKUP_STALE_CRIT_HOURS, unit: "h", direction: "above" },
        async evaluate(ctx, t) {
          const o = await overview(ctx);
          if (!o) return [];
          const breaches: Breach[] = [];
          for (const vm of o.vms) {
            if (vm.ageSeconds === null) continue;
            const hours = vm.ageSeconds / 3600;
            if (hours <= t.warn && hours <= t.crit) continue;
            breaches.push({
              entityId: String(vm.vmid),
              severity: hours > t.crit ? "crit" : "warn",
              value: Math.round(hours),
              message: `${vmLabel(vm)}: newest backup is ${Math.round(hours)} h old`,
            });
          }
          return breaches;
        },
        withoutData: vmsWithoutBackup,
      },
      overrides,
    ),
    // A warning, because a new VM has none until its first night.
    issueRule("backup.vm_missing", "No backup at all", "no_backups", overrides, "warn"),
    customRule(
      {
        id: "backup.vm_not_in_job",
        title: "VM in no backup job",
        forTicks: 2,
        envs: ["prod"],
        // Off by default: a VM that has no backups on purpose would keep it firing.
        enabled: false,
        async evaluate(ctx) {
          return (await ourVms(ctx))
            .filter((vm) => vm.inJob === false)
            .map((vm) => ({ entityId: vm.entityId, severity: "warn" as const, message: `${vm.label} is in no backup job` }));
        },
        // One that lost its tag isn't ours anymore, so its alert closes.
        async withoutData(ctx, openEntityIds) {
          const reported = new Set((await guests(ctx)).map(guestEntityId));
          const unknown = new Set((await ourVms(ctx)).filter((vm) => vm.inJob === null).map((vm) => vm.entityId));
          return openEntityIds.filter((id) => !reported.has(id) || unknown.has(id));
        },
      },
      overrides,
    ),
    issueRule("backup.vm_failed", "Backup run failed", "run_failed", overrides),
    customRule(
      {
        id: "backup.size_drop",
        title: "Backup much smaller than usual",
        forTicks: 2,
        envs: ["prod"],
        warn: { default: BACKUP_SIZE_DROP_WARN_PCT, unit: "%", direction: "below" },
        async evaluate(ctx, t) {
          return ((await overview(ctx))?.vms ?? []).flatMap((vm) =>
            vm.size && isSizeDrop(vm.size, t.warn)
              ? [{ entityId: String(vm.vmid), severity: "warn" as const, value: vm.size.pctOfMedian, message: `${vmLabel(vm)}: ${sizeDropText(vm.size)}` }]
              : [],
          );
        },
        // No size, or too few earlier backups, says nothing about the drop.
        withoutData: vmsWithout((vm) => vm.size !== null),
      },
      overrides,
    ),
    issueRule("backup.verify_failed", "Backup failed verification", "verify_failed", overrides),
    issueRule("backup.job_disabled", "Backup job disabled", "job_disabled", overrides),
    customRule(
      {
        id: "backup.datastore_usage",
        title: "Backup datastore filling up",
        forTicks: 2,
        envs: ["prod"],
        warn: { default: BACKUP_DATASTORE_WARN_PCT, unit: "%", direction: "above" },
        crit: { default: BACKUP_DATASTORE_CRIT_PCT, unit: "%", direction: "above" },
        async evaluate(ctx, t) {
          const o = await overview(ctx);
          if (!o?.usage) return [];
          const pct = o.usage.usedPct;
          if (pct < t.warn && pct < t.crit) return [];
          return [
            {
              entityId: o.datastore,
              severity: pct >= t.crit ? "crit" : "warn",
              value: pct,
              message: `PBS datastore ${o.datastore} is ${pct.toFixed(1)}% full`,
            },
          ];
        },
        withoutData: async (ctx, openEntityIds) => ((await overview(ctx))?.usage ? [] : [...openEntityIds]),
      },
      overrides,
    ),
    customRule(
      {
        id: "backup.pbs_jobs",
        title: "PBS maintenance job failed or overdue",
        forTicks: 2,
        envs: ["prod"],
        async evaluate(ctx) {
          return (await pbsJobs(ctx))
            .filter((j) => j.status === "error" || j.status === "warning")
            .map((j) => ({
              entityId: `${j.kind}:${j.id}`,
              severity: j.status === "error" ? ("crit" as const) : ("warn" as const),
              message:
                j.state === "error"
                  ? `PBS ${j.kind} job ${j.id} failed: ${j.stateText ?? "unknown error"}`
                  : `PBS ${j.kind} job ${j.id} last ran ${j.lastRunAt ?? "never"}`,
            }));
        },
        withoutData: async (ctx, openEntityIds) => ((await pbsJobs(ctx)).length > 0 ? [] : [...openEntityIds]),
      },
      overrides,
    ),
    customRule(
      {
        id: "backup.source_unreachable",
        title: "Backup monitoring can't reach Proxmox",
        forTicks: 2,
        envs: ["prod"],
        crit: { default: BACKUP_SOURCE_STALE_MIN, unit: "min", direction: "above" },
        async evaluate(ctx, t) {
          const o = await overview(ctx);
          if (!o) return [];
          // Two missed polls plus slack, never less than the knob: at a 6 h
          // poll interval "15 min without a poll" is just the normal gap.
          const limitMin = Math.max(t.crit, (2 * o.pollSeconds) / 60 + 10);
          const sources = [{ name: "pbs", health: o.pbs.health }, ...o.hosts.map((h) => ({ name: h.name, health: h.health }))];
          const breaches: Breach[] = [];
          for (const { name, health } of sources) {
            const silentMin = health.okAt ? (ctx.now.getTime() - Date.parse(health.okAt)) / 60_000 : Infinity;
            if (silentMin <= limitMin) continue;
            breaches.push({
              entityId: name,
              severity: "crit",
              value: Number.isFinite(silentMin) ? Math.round(silentMin) : undefined,
              message: `${name} API not polled successfully ${health.okAt ? `for ${Math.round(silentMin)} min` : "yet"}${health.error ? `: ${health.error}` : ""}`,
            });
          }
          return breaches;
        },
      },
      overrides,
    ),
  ];
}

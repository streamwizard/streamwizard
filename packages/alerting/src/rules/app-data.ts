import {
  BUCKETS,
  EXPECTED_APPS,
  STALE_AFTER_MS,
  appKey,
  liveContainers,
  orgHasBucket,
  queryAppContainers,
  queryLastWriteByTag,
  type AppContainer,
} from "@repo/metrics";
import type { EnvContext, Severity } from "../types";
import { perTick } from "./builders";
import { NoDataError } from "./no-data";

// What the app.* and server.* rules share (apps.ts, websites.ts): which apps
// are watched, their containers, and whether the server still reports.

export const MINUTE = 60_000;

// An hour back, so a container Docker already removed still counts as the
// app's last known state for a while.
export const containers = perTick(() => queryAppContainers("1h"));
export const lastReports = perTick(() => queryLastWriteByTag("server_cpu", "host", "24h"));

export const hasData = () => orgHasBucket(BUCKETS.webserver);
export const ageMs = (ctx: EnvContext, iso: string) => (iso ? ctx.now.getTime() - Date.parse(iso) : Infinity);

/** The server whose Telegraf is still writing, or undefined. */
export async function reportingHost(ctx: EnvContext): Promise<string | undefined> {
  return (await lastReports(ctx)).find((r) => ageMs(ctx, r.lastSeen) <= STALE_AFTER_MS)?.tagValue;
}

/**
 * The server to judge; undefined in an org that doesn't watch one. Without
 * fresh data nothing below can tell a dead app from a blind spot, so then
 * every other rule has no answer and server.telegraf_silent is the one that
 * fires.
 */
export async function watchedHost(ctx: EnvContext): Promise<string | undefined> {
  if (!hasData()) return undefined;
  const host = await reportingHost(ctx);
  if (!host) throw new NoDataError("Telegraf on the Dokploy server is silent");
  return host;
}

interface WatchedApp {
  env: string;
  app: string;
  /** Entity id. */
  key: string;
  label: string;
}

export const labelOf = (env: string, app: string) => `${app} (${env})`;

/** The apps that belong on the server. */
export async function watchedApps(ctx: EnvContext, staging: boolean): Promise<WatchedApp[]> {
  if (!(await watchedHost(ctx))) return [];
  return EXPECTED_APPS.filter(({ env }) => staging || env !== "staging").map(({ env, app }) => ({
    env,
    app,
    key: appKey(env, app),
    label: labelOf(env, app),
  }));
}

/** When Telegraf last reported any container, in ms; undefined when it has none. */
export function newestContainerReport(all: AppContainer[]): number | undefined {
  const newest = Math.max(...all.map((c) => Date.parse(c.lastSeen)).filter((t) => !Number.isNaN(t)));
  return Number.isFinite(newest) ? newest : undefined;
}

interface AppContainers extends WatchedApp {
  /** Every container Telegraf saw of the app, newest first. */
  containers: AppContainer[];
  /** The ones that are running. */
  live: AppContainer[];
}

/**
 * Each watched app with its containers. Throws while the container data is old.
 * Telegraf's docker input can fail or lag on its own while the server numbers
 * keep coming, and then every app would read as down. So "running" is judged
 * as of the newest container report, not as of now.
 */
export async function appsWithContainers(ctx: EnvContext, staging: boolean): Promise<AppContainers[]> {
  const apps = await watchedApps(ctx, staging);
  if (apps.length === 0) return [];
  const all = await containers(ctx);
  const asOf = newestContainerReport(all);
  if (asOf === undefined || ctx.now.getTime() - asOf > STALE_AFTER_MS) {
    throw new NoDataError("containers on the Dokploy server");
  }
  const byApp = new Map<string, AppContainer[]>();
  for (const c of all) byApp.set(c.key, [...(byApp.get(c.key) ?? []), c]);
  return apps.map((a) => {
    const own = byApp.get(a.key) ?? [];
    return { ...a, containers: own, live: liveContainers(own, asOf) };
  });
}

/** Staging, when it is watched at all, must not page anyone. */
export const capped = (env: string, severity: Severity): Severity => (env === "staging" ? "warn" : severity);

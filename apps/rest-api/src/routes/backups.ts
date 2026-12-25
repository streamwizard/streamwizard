import { createServiceAuth } from "@repo/service-token";
import { supabase } from "@repo/supabase";
import { insertBackupEvent, listBackupEvents } from "@repo/supabase/queries/platform/backups";
import { Hono } from "hono";
import { backupConfig } from "@/modules/backups/config";
import { cachedBackupEventsSince, cachedBackupPoll, invalidateBackupCache } from "@/modules/backups/cache";
import { env } from "@/env";
import { internalCallerKeys } from "@/lib/service-keys";
import { internalAuth } from "@/middleware/internal-auth";
import { backupPoller } from "@/modules/backups/poller";
import { createBackupsInternalRoute } from "@/routes/internal-backups";
import { createProxmoxWebhookRoute } from "@/routes/proxmox-webhook";

// Wiring for backup monitoring. Both routes answer 404 unless the PBS config
// is set (prod only), so staging never stores or serves anything.

/** POST /webhooks/proxmox — shared-secret header auth inside the route. */
export const proxmoxWebhook = createProxmoxWebhookRoute({
  secret: backupConfig ? env.BACKUP_WEBHOOK_SECRET : undefined,
  loadPoll: () => cachedBackupPoll(backupConfig!.pollId),
  insert: (row) => insertBackupEvent(supabase, row),
  onStored: () => {
    invalidateBackupCache();
    backupPoller?.pollSoon();
  },
});

/** /internal/backups — service token (scope `backups`), called by web-admin's server only. */
export const internalBackups = new Hono();
internalBackups.use("*", async (c, next) => (backupConfig ? next() : c.json({ error: "Not found" }, 404)));
internalBackups.use(
  "*",
  internalAuth({
    scope: "backups",
    auth: createServiceAuth({ audience: "rest-api", jwks: internalCallerKeys() }),
    legacySecret: env.REST_API_INTERNAL_SECRET,
  }),
);
internalBackups.route(
  "/",
  createBackupsInternalRoute({
    loadPoll: () => cachedBackupPoll(backupConfig!.pollId),
    listEventsSince: (since) => cachedBackupEventsSince(since),
    listEvents: (opts) => listBackupEvents(supabase, opts),
    forcePoll: backupPoller
      ? async () => {
          const result = await backupPoller!.poll({ force: true });
          invalidateBackupCache();
          return result;
        }
      : null,
  }),
);

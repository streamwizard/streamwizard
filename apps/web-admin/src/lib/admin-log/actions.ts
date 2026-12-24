// Everything the admin log can say, one key per thing an admin does. The page
// shows the words; the database keeps only the key, so a key stays when its
// words change, and a retired one stays here for a year.

interface AdminActionInfo {
  /** Reads after the admin's name: "removed an authenticator". */
  label: string;
  /**
   * It opens a customer's screen, logs or files, or hands over a password.
   * Without its row in the log it doesn't go through (logged.ts).
   */
  opens?: true;
  /** The page does this by itself, over and over (autosave, a lost connection): one row an hour per admin and target. */
  repeats?: true;
}

const ACTIONS = {
  // Accounts
  "users.grant-admin": { label: "gave the admin role" },
  "users.remove-admin": { label: "removed the admin role" },
  "users.reset-authenticator": { label: "reset the authenticator" },
  "users.unlink-discord": { label: "unlinked Discord" },
  "users.resync-eventsub": { label: "resynced EventSub" },
  "users.ban": { label: "banned" },
  "users.unban": { label: "lifted the ban" },
  "users.delete": { label: "deleted the account" },
  "subscriptions.grant": { label: "granted a plan" },
  "subscriptions.revoke": { label: "revoked a plan" },
  "subscriptions.update": { label: "changed a plan" },

  // Diagnostics that users sent from the Live app
  "live-diagnostics.open": { label: "opened a user's Live diagnostics", opens: true, repeats: true },
  "live-diagnostics.read-file": { label: "read a file of a user's Live diagnostics", opens: true },
  "live-diagnostics.download-file": { label: "downloaded a file of a user's Live diagnostics", opens: true },
  "live-diagnostics.read-server-logs": { label: "read the server logs of a user's streams", opens: true, repeats: true },
  "live-diagnostics.read-obs-log": { label: "read a user's OBS log", opens: true },
  "live-diagnostics.download-obs-log": { label: "downloaded a user's OBS log", opens: true },

  // Cloud OBS, ingest and the auto-switcher
  "nodes.open-instance": { label: "opened a Cloud OBS (screen or controls)", opens: true, repeats: true },
  "nodes.read-obs-password": { label: "read an OBS password", opens: true },
  // Nothing writes this one any more; older log rows have it.
  "nodes.create-instance": { label: "created a Cloud OBS" },
  "nodes.start-instance": { label: "started a Cloud OBS" },
  "nodes.stop-instance": { label: "stopped a Cloud OBS" },
  "nodes.remove-instance": { label: "removed a Cloud OBS" },
  "nodes.create": { label: "added an OBS node" },
  "nodes.update": { label: "changed an OBS node" },
  "nodes.delete": { label: "deleted an OBS node" },
  "nodes.revoke-key": { label: "revoked an OBS node's key" },
  "nodes.replace-key": { label: "made a new key for an OBS node" },
  "ingest-nodes.create": { label: "added an ingest server" },
  "ingest-nodes.update": { label: "changed an ingest server" },
  "ingest-nodes.delete": { label: "deleted an ingest server" },
  "ingest-nodes.revoke-key": { label: "revoked an ingest server's key" },
  "ingest-nodes.replace-key": { label: "made a new key for an ingest server" },
  "auto-switcher.save": { label: "changed the auto-switcher" },
  "auto-switcher.set-override": { label: "forced a scene" },
  "auto-switcher.clear-override": { label: "stopped forcing a scene" },

  // Alerts
  "alerts.silence": { label: "silenced an alert" },
  "alerts.unsilence": { label: "ended an alert's silence" },
  "alerts.close": { label: "closed an alert" },
  "alerts.save-notifications": { label: "changed where alerts go" },
  "alerts.test-notification": { label: "sent a test alert" },
  "alerts.save-rule": { label: "changed an alert rule" },
  "alerts.reset-rule": { label: "reset an alert rule" },
  "vms.save-alerts": { label: "changed a VM's alerts" },

  // Review queues and reader comments
  "widget-library.approve": { label: "approved a widget" },
  "widget-library.reject": { label: "rejected a widget" },
  "workflow-library.approve": { label: "approved a workflow" },
  "workflow-library.refuse": { label: "refused a workflow" },
  "workflow-library.take-down": { label: "took a workflow out of the library" },
  "reader-comments.approve": { label: "approved a reader's comment" },
  "reader-comments.hide": { label: "hid a reader's comment" },
  "reader-comments.delete": { label: "deleted a reader's comment" },
  "reader-comments.block": { label: "blocked a reader from commenting" },
  "reader-comments.unblock": { label: "let a reader comment again" },
  "reader-comments.open": { label: "turned a post's comments on" },
  "reader-comments.close": { label: "turned a post's comments off" },

  // Content
  "cms.create": { label: "started a post" },
  "cms.duplicate": { label: "duplicated a post" },
  "cms.save-draft": { label: "edited a draft", repeats: true },
  "cms.restore-revision": { label: "restored an old version" },
  "cms.discard-changes": { label: "discarded a draft's changes" },
  "cms.keep-both": { label: "kept both versions of a draft" },
  "cms.take-proposal": { label: "took over an AI agent's change" },
  "cms.dismiss-proposal": { label: "dismissed an AI agent's change" },
  "cms.trash": { label: "moved a post to the trash" },
  "cms.untrash": { label: "took a post out of the trash" },
  "cms.publish": { label: "published a post" },
  "cms.unpublish": { label: "took a post off the site" },
  "cms.archive": { label: "archived a post" },
  "cms.unarchive": { label: "took a post out of the archive" },
  "cms.schedule": { label: "scheduled a post" },
  "cms.move-schedule": { label: "moved a planned update" },
  "cms.unschedule": { label: "cancelled a post's schedule" },
  "cms.dismiss-schedule-failure": { label: "dismissed a failed schedule" },
  "cms.add-comment": { label: "commented on a draft" },
  "cms.resolve-comment": { label: "resolved a comment on a draft" },
  "cms.reopen-comment": { label: "reopened a comment on a draft" },
  "cms.delete-comment": { label: "deleted a comment on a draft" },
  "cms.set-review-state": { label: "changed a draft's review state" },
  "cms.preview": { label: "previewed a draft on the site", repeats: true },
  "cms.create-preview-link": { label: "made a preview link to share" },
  "cms.revoke-preview-link": { label: "turned a preview link off" },
  "cms.revoke-preview-links": { label: "turned all preview links of a post off" },
  "cms.create-author": { label: "added an author" },
  "cms.save-author": { label: "changed an author" },
  "cms.delete-author": { label: "deleted an author" },
  "cms.restore-author": { label: "restored an author" },
  "cms.create-category": { label: "added a category" },
  "cms.save-category": { label: "changed a category" },
  "cms.delete-category": { label: "deleted a category" },
  "cms.create-tag": { label: "added a tag" },
  "cms.save-tag": { label: "changed a tag" },
  "cms.delete-tag": { label: "deleted a tag" },
  "cms.merge-tags": { label: "merged two tags" },
  "cms.start-upload": { label: "started an image upload" },
  "cms.finish-upload": { label: "uploaded an image" },
  "cms.save-image": { label: "changed an image's alt text" },
  "cms.save-image-focus": { label: "changed an image's focus point" },
  "cms.replace-image": { label: "replaced an image" },
  "cms.delete-image": { label: "deleted an image" },
  "cms.create-agent-key": { label: "made an AI agent key" },
  "cms.revoke-agent-key": { label: "turned an AI agent key off" },

  // Discord
  "discord.save-welcome": { label: "changed the welcome settings" },
  "discord.test-welcome": { label: "sent a test welcome" },
  "discord.save-activity": { label: "changed activity tracking" },
  "discord.save-live": { label: "changed the go-live settings" },
  "discord.create-live-role": { label: "created the live role" },
  "discord.save-logs": { label: "changed the event log's settings" },
  "discord.test-log": { label: "sent a test log event" },
  "discord.save-command-roles": { label: "changed who may use a command" },
  "discord.create-voice-lobby": { label: "added a voice lobby" },
  "discord.save-voice-lobby": { label: "changed a voice lobby" },
  "discord.remove-voice-lobby": { label: "removed a voice lobby" },
  "discord.save-voice": { label: "changed the voice staff roles" },
  "discord.lift-rename-block": { label: "lifted a voice rename block" },
  "discord.create-announcement": { label: "started an announcement" },
  "discord.save-announcement": { label: "edited an announcement", repeats: true },
  "discord.post-announcement": { label: "posted an announcement" },
  "discord.schedule-announcement": { label: "scheduled an announcement" },
  "discord.unschedule-announcement": { label: "cancelled a scheduled announcement" },
  "discord.delete-announcement": { label: "deleted an announcement" },
  "discord.create-message": { label: "started a message" },
  "discord.save-message": { label: "edited a message", repeats: true },
  "discord.publish-message": { label: "published a message" },
  "discord.delete-message": { label: "deleted a message" },
  "discord.upload-banner": { label: "uploaded a banner image" },
  "discord.block-server": { label: "turned the bot off in a Discord server" },
  "discord.unblock-server": { label: "allowed the bot in a Discord server again" },

  // Tickets
  "tickets.claim": { label: "claimed a ticket" },
  "tickets.close": { label: "closed a ticket" },
  "tickets.change": { label: "changed a ticket" },
  "tickets.reply": { label: "replied in a ticket" },
  "tickets.save-settings": { label: "changed the ticket settings" },
  "tickets.repost-panel": { label: "posted the ticket panel again" },
  "tickets.save-messages": { label: "changed the ticket messages" },
  "tickets.save-automation": { label: "changed the ticket automation" },
  "tickets.save-panel": { label: "changed the ticket panel" },
  "tickets.create-category": { label: "added a ticket category" },
  "tickets.save-category": { label: "changed a ticket category" },
  "tickets.remove-category": { label: "removed a ticket category" },
  "tickets.restore-category": { label: "restored a ticket category" },
  "tickets.reorder-categories": { label: "reordered the ticket categories" },
  "tickets.save-form": { label: "changed a ticket form" },
  "tickets.save-opening-message": { label: "changed a ticket's opening message" },
  "tickets.create-product": { label: "added a ticket product" },
  "tickets.save-product": { label: "changed a ticket product" },
  "tickets.remove-product": { label: "removed a ticket product" },
  "tickets.restore-product": { label: "restored a ticket product" },
  "tickets.reorder-products": { label: "reordered the ticket products" },
  "tickets.create-tag": { label: "added a ticket tag" },
  "tickets.save-tag": { label: "changed a ticket tag" },
  "tickets.remove-tag": { label: "removed a ticket tag" },
  "tickets.reorder-tags": { label: "reordered the ticket tags" },
} satisfies Record<string, AdminActionInfo>;

export type AdminAction = keyof typeof ACTIONS;

export const ADMIN_ACTIONS: Record<AdminAction, AdminActionInfo> = ACTIONS;

/** The words for a stored key. A row from another version of the app can hold one this one doesn't know. */
export function adminActionLabel(action: string): string {
  return action in ADMIN_ACTIONS ? ADMIN_ACTIONS[action as AdminAction].label : action;
}

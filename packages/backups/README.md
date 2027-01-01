# @repo/backups

Reads the state of our server backups (Proxmox Backup Server and Proxmox VE) and gives each machine one clear status.

## What you can import

| Import | What it gives you |
|---|---|
| `@repo/backups` | `status` (is this backup fine?), `normalize` (raw answers to our types), `size-drop` (is the newest backup much smaller than usual?), `usage` and `chunk-index` (how much space a backup takes), `webhook` (messages from Proxmox), `thresholds` |

One rule matters most here: old data is never shown as healthy. If we could not refresh it, a good backup becomes "unknown".

## Settings

It reads no settings (env variables).

## Who uses it

`rest-api` collects the data, `web-admin` shows it, `@repo/alerting` warns about it.

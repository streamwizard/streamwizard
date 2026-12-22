# @repo/proxmox

A read-only client for Proxmox VE, the software our servers run on.

## What you can import

| Import | What it gives you |
|---|---|
| `@repo/proxmox` | `createProxmoxClient`, `parsePveHosts` (reads the list of hosts) and helpers for the network settings of a machine |

## Settings

It reads no settings itself. The app passes them in.

## Who uses it

`rest-api` and `web-admin`.

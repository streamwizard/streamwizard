# @repo/proxmox

A read-only client for Proxmox VE, the software our servers run on.

## What you can import

| Import | What it gives you |
|---|---|
| `@repo/proxmox` | `createProxmoxClient`, `parsePveHosts` (reads the list of hosts), `certificateFingerprintSchema` and helpers for the network settings of a machine |

## Settings

It reads no settings itself. The app passes them in.

`PVE_HOSTS` is a JSON array with one object per host:

| Field | What |
|---|---|
| `name` | Our label for the host |
| `url` | `https://host:8006`, without `/api2/json` |
| `tokenId`, `tokenSecret` | A read-only API token |
| `node` | Optional: the node name in Proxmox, when it isn't `name` |
| `fingerprint` | Optional: the SHA-256 fingerprint of the host's certificate |

## Certificates

A server with a certificate from a public issuer needs nothing extra. For a server with its own certificate, give `createProxmoxClient` the `fingerprint`: 64 hex digits, with or without colons, in any case. Then only that exact certificate is accepted, whatever its name, issuer or end date, and the API token is sent only after that check. Without a fingerprint the normal certificate checks apply.

Read the fingerprint on the server itself:

```bash
openssl x509 -noout -fingerprint -sha256 -in <certificate file>
```

The certificate file is `/etc/proxmox-backup/proxy.pem` on the backup server. On a Proxmox VE host it is `/etc/pve/local/pveproxy-ssl.pem` when that file exists, and `/etc/pve/local/pve-ssl.pem` otherwise.

A new certificate has a new fingerprint, so change the setting when a server's certificate is replaced or renewed.

## Who uses it

`rest-api` and `web-admin`.

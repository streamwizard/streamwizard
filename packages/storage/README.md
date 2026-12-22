# @repo/storage

Stores files in Cloudflare R2, or anything else that speaks S3 (like MinIO).

## What you can import

| Import | What it gives you |
|---|---|
| `@repo/storage` | `R2Storage`: upload links, reading, listing and deleting files |

## Settings

It reads no settings itself. The app passes in the keys and the bucket.

## Who uses it

`rest-api`, `web-streamwizard`, `web-admin` and `discord-bot`. Servers only: the keys must never reach a browser.

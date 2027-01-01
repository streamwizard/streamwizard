# Supabase Backup

Automated PostgreSQL backup service for Supabase. Runs on a schedule, compresses and AES-256 encrypts backups, stores them to any mounted directory, and sends Discord notifications on success or failure.

## What gets backed up

- All schemas (public, auth, storage, cron, realtime, etc.)
- All table data
- Indexes, views, functions, triggers, sequences, constraints
- RLS policies and privileges (GRANT/REVOKE)
- Global roles and permissions, without role passwords (`pg_dumpall --globals-only --no-role-passwords`). If this part fails, the backup is still kept and the notification and status file carry a warning.

## What is not in it

| What | Where it lives | Backup |
|---|---|---|
| Files: clips, overlay images, CMS images | S3-compatible buckets (`packages/storage`) | None from this repository. The database only holds their addresses, so a deleted file doesn't come back with a restore |
| Settings and secrets | Infisical, on the server with the apps. Doppler for an app that still has a `DOPPLER_TOKEN` | Not in this one: [a backup of Infisical](../../docs/rebuild-server.md#before-it-happens). The passphrase of the backups and the sign-in for Infisical belong in the password manager, outside both |
| Metrics | InfluxDB, on the server with the apps | None. After a loss the charts start empty and nothing else breaks |

## Stack

- Python 3.12
- `pg_dump` / `pg_dumpall` (PostgreSQL 17 client)
- GPG (AES-256 symmetric encryption)
- `schedule` library for in-process cron

## Retention

| Setting | Default | Description |
|---|---|---|
| `KEEP_DAILY` | 7 | One backup per day for 7 days |
| `KEEP_WEEKLY` | 4 | One backup per week for 4 weeks |
| `KEEP_MONTHLY` | 3 | One backup per month for 3 months |

## Setup

### 1. Clone and configure

```bash
git clone https://github.com/streamwizard/streamwizard.git
cd streamwizard/infra/supabase-backup
cp .env.example .env
nano .env
```

### 2. Configure `.env`

```env
# Supabase connection: password separate to avoid URL encoding issues with special characters
# Find your connection string at: Supabase Dashboard → Project → Settings → Database → Connection string → URI
# Find your password at: Supabase Dashboard → Project → Settings → Database → Database password
SUPABASE_URL=postgresql://postgres.YOUR_PROJECT_REF@aws-0-eu-central-1.pooler.supabase.com:5432/postgres
PGPASSWORD=your_supabase_database_password

# Discord webhook for success/failure notifications
DISCORD_WEBHOOK=https://discord.com/api/webhooks/...

# AES-256 encryption passphrase: store this in your password manager
# Without this passphrase backups cannot be decrypted
BACKUP_PASSPHRASE=your_strong_passphrase

# The folder on this machine that keeps the backups: any local folder or network share
BACKUP_HOST_DIR=/mnt/backups/supabase

# Ping address of an outside monitor, see step 3
HEALTHCHECKS_PING_URL=https://hc-ping.com/...
```

### 3. Set up the alerts

A failed backup goes to Discord. When the whole machine stops, only something outside it can tell you:

1. Make a check at [healthchecks.io](https://healthchecks.io) with a period of 1 day and a grace time of 2 hours, and let it notify you.
2. Put its ping address in `HEALTHCHECKS_PING_URL`. A good backup pings it, a failed one pings `/fail`. No ping within a day also alerts. Without the setting everything works, and the daily message says that the monitor is missing.

A backup that is under half of its usual size is kept, and its message in Discord turns into a warning: see [Much smaller than usual](#much-smaller-than-usual).

With CheckMK on this machine, add the local check too. Install it as a link, so it looks in the same `BACKUP_HOST_DIR` as the backup:

```bash
ln -sf "$PWD/check_supabase_backup" /usr/lib/check_mk_agent/local/
```

### 4. Start

```bash
docker compose up -d
```

### 5. Trigger a manual test run

```bash
docker compose exec supabase-backup python -c "from backup import run_backup; run_backup()"
```

### 6. Update

Nothing updates this machine by itself. After a change to this folder:

```bash
git pull
docker compose up -d --build
```

If `git pull` refuses because `docker-compose.yml` was changed here, look with `git diff` which folder it mounts, put that folder in `.env` as `BACKUP_HOST_DIR`, and take the file back with `git checkout docker-compose.yml`. If Compose asks for `BACKUP_HOST_DIR`, the old container keeps running until you have set it.

Then do step 5 once more. It has to end with "Supabase Backup Succeeded" in Discord.

## Configuration

Set these in `.env`. `docker-compose.yml` passes them on, and needs no changes itself.

| Variable | Default | Description |
|---|---|---|
| `SUPABASE_URL` | required | Postgres connection string (without password) |
| `PGPASSWORD` | required | Supabase database password |
| `DISCORD_WEBHOOK` | required | Discord webhook URL |
| `BACKUP_PASSPHRASE` | required | GPG encryption passphrase |
| `BACKUP_HOST_DIR` | required | Folder on this machine that keeps the backups. In the container it is `/backups` |
| `HEALTHCHECKS_PING_URL` | none | Outside monitor to ping after each backup |
| `SCHEDULE_TIME` | `01:00` | Daily run time (24h format) |
| `KEEP_DAILY` | `7` | Daily backups to keep |
| `KEEP_WEEKLY` | `4` | Weekly backups to keep |
| `KEEP_MONTHLY` | `3` | Monthly backups to keep |

## File format

Backups are saved as `streamwizard-YYYY-MM-DD_HH-MM.sql.gz.gpg`, gzip compressed then AES-256 encrypted.

## Restoring a backup

Bringing production back after a bad release, from the backup each release makes, is in [docs/going-back.md](../../docs/going-back.md).

### Quick inspect (first 50 lines of SQL)

```bash
gpg --decrypt streamwizard-2026-06-01_01-00.sql.gz.gpg | zcat | head -50
```

### A copy to look at, with DBeaver

This puts a backup in a temporary, empty database. It isn't how production comes back: for that, see [going back](../../docs/going-back.md#bring-back-the-database).

The copy holds everything production holds. Do this on your own computer, keep the `127.0.0.1:` in step 1 (only this computer can reach the database then), and don't skip step 4.

```bash
# 1. Start a temp Postgres container, with a new password
password=$(openssl rand -hex 16) && echo "$password"
docker run --name temp-db -e POSTGRES_PASSWORD="$password" -p 127.0.0.1:5432:5432 -d postgres:17

# 2. Decrypt and restore
gpg --decrypt streamwizard-2026-06-01_01-00.sql.gz.gpg | zcat | docker exec -i temp-db psql -U postgres

# 3. Connect DBeaver to:
#    Host:     127.0.0.1
#    Port:     5432
#    Database: postgres
#    Username: postgres
#    Password: the one step 1 printed

# 4. Clean up when done: removes container and all data
docker rm -f -v temp-db
```

If the copy has to be on a server, reach it through SSH and leave the address as it is: `ssh -L 5432:127.0.0.1:5432 you@the-server`, then connect DBeaver to 127.0.0.1 on your own computer.

## Certificate check

A backup only connects to a server that proves it is ours: its certificate must be signed by Supabase and carry the name in `SUPABASE_URL`. An `sslmode` in that address doesn't change this. The [release backup](release) works the same way.

`supabase-ca.crt` holds Supabase's two production roots, and is part of the image. No setting needed.

When a backup fails with `certificate verify failed`:

1. Check that the host in `SUPABASE_URL` is the one the Supabase dashboard shows.
2. In the dashboard, open Database > Settings > SSL configuration and download the certificate. If it isn't one of those in `supabase-ca.crt`, Supabase has a new one: add it to that file with a pull request, and update the backup (see [Update](#6-update)).

`server certificate ... does not match host name` means that `SUPABASE_URL` has an IP address or another name in it. Use the address from the dashboard.

## Much smaller than usual

The backup warns when it is under 50% of the median size of the backups from the 7 days before. It needs at least 3 of those, so a new machine stays quiet for the first days. The backup itself worked and is kept.

1. Was a lot of data removed on purpose? Then nothing is wrong. The warning stops by itself after a few days, when the smaller size is the usual one.
2. If not, look at what is in it with [a copy](#a-copy-to-look-at-with-dbeaver), and compare it with the backup of a day earlier.
3. Older backups are removed by the normal [retention](#retention). If data is missing, first copy the last good backup to another folder.

## Tests

```bash
pip install -r requirements.txt
python -m unittest backup_test   # needs gpg, no database or network
./certificate.test.sh            # needs Docker: builds the image, backs up a small test database
```

CI runs them on every PR that touches this folder.

## GDPR notes

- Backups are AES-256 encrypted at rest
- Passphrase is passed via file descriptor, never exposed in process arguments
- Retention is capped at 3 months by default

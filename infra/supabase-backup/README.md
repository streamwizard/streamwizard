# Supabase Backup

Automated PostgreSQL backup service for Supabase. Runs on a schedule, compresses and AES-256 encrypts backups, stores them to any mounted directory, and sends Discord notifications on success or failure.

## What gets backed up

- All schemas (public, auth, storage, cron, realtime, etc.)
- All table data
- Indexes, views, functions, triggers, sequences, constraints
- RLS policies and privileges (GRANT/REVOKE)
- Global roles and permissions, without role passwords (`pg_dumpall --globals-only --no-role-passwords`). If this part fails, the backup is still kept and the notification and status file carry a warning.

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
```

### 3. Configure backup destination

By default backups are written to `/backups` inside the container. Mount any local directory or network share in `docker-compose.yml`:

```yaml
volumes:
  - /your/backup/path:/backups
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

Then do step 5 once more. It has to end with "Supabase Backup Succeeded" in Discord.

## Configuration

Set these in `.env`. `docker-compose.yml` passes them on, except `BACKUP_DIR`: that path is inside the container, so change the mounted volume instead.

| Variable | Default | Description |
|---|---|---|
| `SUPABASE_URL` | required | Postgres connection string (without password) |
| `PGPASSWORD` | required | Supabase database password |
| `DISCORD_WEBHOOK` | required | Discord webhook URL |
| `BACKUP_PASSPHRASE` | required | GPG encryption passphrase |
| `SCHEDULE_TIME` | `01:00` | Daily run time (24h format) |
| `KEEP_DAILY` | `7` | Daily backups to keep |
| `KEEP_WEEKLY` | `4` | Weekly backups to keep |
| `KEEP_MONTHLY` | `3` | Monthly backups to keep |
| `BACKUP_DIR` | `/backups` | Backup destination inside container |

## File format

Backups are saved as `streamwizard-YYYY-MM-DD_HH-MM.sql.gz.gpg`, gzip compressed then AES-256 encrypted.

## Restoring a backup

Bringing production back after a bad release, from the backup each release makes, is in [docs/going-back.md](../../docs/going-back.md).

### Quick inspect (first 50 lines of SQL)

```bash
gpg --decrypt streamwizard-2026-06-01_01-00.sql.gz.gpg | zcat | head -50
```

### Full restore + browse with DBeaver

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

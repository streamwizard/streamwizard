import os
import subprocess
import gzip
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from statistics import median
from urllib.parse import quote

import requests
import schedule
import time

SUPABASE_URL = os.environ["SUPABASE_URL"]
PGPASSWORD = os.environ["PGPASSWORD"]
DISCORD_WEBHOOK = os.environ["DISCORD_WEBHOOK"]
BACKUP_PASSPHRASE = os.environ["BACKUP_PASSPHRASE"]
BACKUP_DIR = Path(os.environ.get("BACKUP_DIR", "/backups"))
SCHEDULE_TIME = os.environ.get("SCHEDULE_TIME", "01:00")
STATUS_FILE = BACKUP_DIR / ".backup_status.json"

# Ping address of a check at healthchecks.io or a service like it. Optional.
PING_URL = os.environ.get("HEALTHCHECKS_PING_URL", "")
NO_MONITOR = "No outside monitor is set, so nobody hears it when this machine stops. See the README."

# What the certificate of the database server is checked against.
CA_FILE = os.environ.get("PGSSLROOTCERT", str(Path(__file__).with_name("supabase-ca.crt")))

KEEP_DAILY = int(os.environ.get("KEEP_DAILY", "7"))
KEEP_WEEKLY = int(os.environ.get("KEEP_WEEKLY", "4"))
KEEP_MONTHLY = int(os.environ.get("KEEP_MONTHLY", "3"))

# A backup under this part of the usual size gets a warning. The usual size is the
# median of the backups from the days before, if there are enough of them. Same
# limits as the alert for the servers (packages/backups/src/size-drop.ts).
SIZE_DROP_PERCENT = 50
SIZE_DROP_DAYS = 7
SIZE_DROP_MIN_BACKUPS = 3

GREEN, YELLOW, RED = 0x57F287, 0xFEE75C, 0xED4245
MAX_DESCRIPTION = 4096  # Discord refuses a longer embed description.


def write_status(success: bool, message: str, size_mb: float = 0, warning: str = ""):
    """Best effort: the folder can be what is broken, and the other reports still have to go out."""
    try:
        BACKUP_DIR.mkdir(parents=True, exist_ok=True)
        STATUS_FILE.write_text(json.dumps({
            "success": success,
            "message": message,
            "warning": warning,
            "size_mb": size_mb,
            "timestamp": datetime.now().isoformat(),
        }))
    except OSError as e:
        print(f"[{datetime.now()}] Could not write the status file: {e}")


def send_discord(title: str, message: str, color: int):
    """Best effort: a backup never fails because Discord is unreachable."""
    try:
        response = requests.post(DISCORD_WEBHOOK, json={
            "embeds": [{
                "title": title,
                "description": message[:MAX_DESCRIPTION],
                "color": color,
                "footer": {"text": "Supabase Backup"},
                "timestamp": datetime.now(timezone.utc).isoformat(),
            }]
        }, timeout=10)
        if not response.ok:
            print(f"[{datetime.now()}] Discord refused the notification: HTTP {response.status_code}")
    except requests.RequestException as e:
        # The error text holds the webhook URL, so only its type is logged.
        print(f"[{datetime.now()}] Could not send the Discord notification: {type(e).__name__}")


def ping_monitor(suffix: str = ""):
    """Tells the outside monitor that today's backup is done, or with /fail that
    it isn't. The monitor also alerts when no ping comes, so this never raises."""
    if not PING_URL:
        return
    for wait in (10, 60, 0):
        try:
            requests.post(PING_URL + suffix, timeout=10).raise_for_status()
            return
        except requests.RequestException as e:
            # The error text holds the address, which is a key, so only its type is logged.
            print(f"[{datetime.now()}] Could not reach the outside monitor: {type(e).__name__}")
            time.sleep(wait)


def backup_time(file: Path) -> datetime | None:
    """When a backup was made, from its name. None for a file with another name."""
    try:
        return datetime.strptime(file.name, "streamwizard-%Y-%m-%d_%H-%M.sql.gz.gpg")
    except ValueError:
        return None


def size_drop_warning(new_file: Path) -> str:
    """A warning when the new backup is much smaller than usual, or "".

    A dump can miss most of its data and still end well.
    """
    made = backup_time(new_file)
    earlier = []
    for f in BACKUP_DIR.glob("streamwizard-*.sql.gz.gpg"):
        dt = backup_time(f)
        if dt and made and dt < made and (made.date() - dt.date()).days <= SIZE_DROP_DAYS:
            earlier.append(f.stat().st_size)
    if len(earlier) < SIZE_DROP_MIN_BACKUPS:
        return ""

    size, usual = new_file.stat().st_size, median(earlier)
    if size * 100 >= usual * SIZE_DROP_PERCENT:
        return ""
    mb = 1024 * 1024
    return (
        f"This backup is much smaller than usual: {size / mb:.2f} MB, usually {usual / mb:.2f} MB. "
        "Data may be missing. What to do: see Much smaller than usual in the README of the backup."
    )


def prune_backups():
    now = datetime.now()
    all_backups = sorted(BACKUP_DIR.glob("streamwizard-*.sql.gz.gpg"), reverse=True)

    keep = set()

    seen_days = set()
    for f in all_backups:
        dt = backup_time(f)
        if not dt:
            continue
        day_key = dt.date()
        if (now.date() - day_key).days <= KEEP_DAILY and day_key not in seen_days:
            keep.add(f)
            seen_days.add(day_key)

    seen_weeks = set()
    for f in all_backups:
        dt = backup_time(f)
        if not dt:
            continue
        week_key = dt.isocalendar()[:2]
        cutoff = now - timedelta(weeks=KEEP_WEEKLY)
        if dt >= cutoff and week_key not in seen_weeks:
            keep.add(f)
            seen_weeks.add(week_key)

    seen_months = set()
    for f in all_backups:
        dt = backup_time(f)
        if not dt:
            continue
        month_key = (dt.year, dt.month)
        cutoff = now - timedelta(days=KEEP_MONTHLY * 30)
        if dt >= cutoff and month_key not in seen_months:
            keep.add(f)
            seen_months.add(month_key)

    removed = []
    for f in all_backups:
        if f not in keep:
            f.unlink()
            removed.append(f.name)

    return removed


def database_url() -> str:
    """SUPABASE_URL, but only for a server whose certificate and name are right."""
    # In a connection string the last value counts, so this also replaces an
    # sslmode that is already in there.
    separator = "&" if "?" in SUPABASE_URL else "?"
    return f"{SUPABASE_URL}{separator}sslmode=verify-full&sslrootcert={quote(CA_FILE, safe='')}"


def pg(command: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(command, capture_output=True, env={**os.environ, "PGPASSWORD": PGPASSWORD})


def encrypt(data: bytes, output_file: Path):
    # AES-256, passphrase passed via fd to keep it out of argv
    pp_read_fd, pp_write_fd = os.pipe()
    os.write(pp_write_fd, BACKUP_PASSPHRASE.encode() + b"\n")
    os.close(pp_write_fd)

    try:
        result = subprocess.run(
            [
                "gpg", "--batch", "--yes",
                "--passphrase-fd", str(pp_read_fd),
                "--pinentry-mode", "loopback",
                "--symmetric", "--cipher-algo", "AES256",
                "--output", str(output_file),
            ],
            input=data,
            capture_output=True,
            pass_fds=(pp_read_fd,),
        )
    finally:
        os.close(pp_read_fd)

    if result.returncode != 0:
        raise RuntimeError(f"GPG encryption failed: {result.stderr.decode()}")


def create_backup(output_file: Path) -> tuple[float, str]:
    """Writes one finished backup. Returns its raw size in MB and a warning, if any."""
    # full schema + data + RLS policies + privileges
    dump = pg(["pg_dump", "--no-password", database_url()])
    if dump.returncode != 0:
        error = dump.stderr.decode()
        if "SSL" in error or "certificate" in error:
            error += "\nWhat to do: see Certificate check in the README of the backup."
        raise RuntimeError(error)

    # Global roles and permissions. Hosted Supabase doesn't let the postgres
    # user read role passwords, so they are left out. The data is worth keeping
    # without the roles, so a failure here is a warning.
    warning = ""
    roles = pg(["pg_dumpall", "--globals-only", "--no-role-passwords", "--no-password", "-d", database_url()])
    if roles.returncode != 0:
        warning = f"The global roles are missing from this backup: {roles.stderr.decode().strip()}"
    raw_data = (roles.stdout if roles.returncode == 0 else b"") + dump.stdout

    # Only a finished file gets the final name, so a failure can't leave a
    # broken backup behind or remove a good one.
    partial_file = output_file.with_name(output_file.name + ".partial")
    try:
        encrypt(gzip.compress(raw_data), partial_file)
        if partial_file.stat().st_size / 1024 / 1024 < 0.01:
            raise RuntimeError("Backup is suspiciously small (< 10KB) — possible empty backup")
        partial_file.replace(output_file)
    finally:
        partial_file.unlink(missing_ok=True)

    return len(raw_data) / 1024 / 1024, warning


def run_backup():
    print(f"[{datetime.now()}] Starting backup...")
    date = datetime.now().strftime("%Y-%m-%d_%H-%M")
    output_file = BACKUP_DIR / f"streamwizard-{date}.sql.gz.gpg"

    try:
        BACKUP_DIR.mkdir(parents=True, exist_ok=True)
        raw_size_mb, warning = create_backup(output_file)
    except Exception as e:
        print(f"[{datetime.now()}] Backup failed: {e}")
        write_status(False, str(e))
        send_discord("❌ Supabase Backup Failed", f"**Error:** {e}", RED)
        ping_monitor("/fail")
        return

    # From here on the backup is safe on disk.
    try:
        warning = f"{warning}\n{size_drop_warning(output_file)}".strip()
    except OSError as e:
        warning = f"{warning}\nThe size could not be compared with earlier backups: {e}".strip()

    removed = []
    try:
        removed = prune_backups()
    except OSError as e:
        warning = f"{warning}\nOld backups could not be removed: {e}".strip()

    size_mb = output_file.stat().st_size / 1024 / 1024
    remaining = len(list(BACKUP_DIR.glob("*.sql.gz.gpg")))

    write_status(True, f"Backup succeeded — {size_mb:.2f} MB encrypted, {remaining} total kept", size_mb, warning)
    print(f"[{datetime.now()}] Backup completed: {output_file} ({size_mb:.2f} MB), pruned {len(removed)}")
    if warning:
        print(f"[{datetime.now()}] Warning: {warning}")

    send_discord(
        "⚠️ Supabase Backup Succeeded With a Warning" if warning else "✅ Supabase Backup Succeeded",
        f"**File:** `{output_file.name}`\n"
        f"**Size (raw):** {raw_size_mb:.2f} MB\n"
        f"**Size (compressed+encrypted):** {size_mb:.2f} MB\n"
        f"**Encrypted:** AES-256\n"
        f"**Retention:** {KEEP_DAILY}d daily / {KEEP_WEEKLY}w weekly / {KEEP_MONTHLY}m monthly\n"
        f"**Pruned:** {len(removed)} backup(s) — {remaining} total kept"
        + (f"\n**Warning:** {warning}" if warning else "")
        + ("" if PING_URL else f"\n{NO_MONITOR}"),
        YELLOW if warning else GREEN,
    )
    ping_monitor()


schedule.every().day.at(SCHEDULE_TIME).do(run_backup)

if __name__ == "__main__":
    print(f"Backup scheduler started — running daily at {SCHEDULE_TIME}")
    print(f"Retention: {KEEP_DAILY} daily / {KEEP_WEEKLY} weekly / {KEEP_MONTHLY} monthly")
    if not PING_URL:
        print(NO_MONITOR)
    while True:
        schedule.run_pending()
        time.sleep(60)

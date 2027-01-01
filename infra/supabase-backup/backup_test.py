"""Tests for backup.py and check_supabase_backup. No database or network; gpg is real.

Run: python -m unittest backup_test
"""

import gzip
import json
import os
import random
import shutil
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest import mock

import requests

PASSPHRASE = "test-passphrase"
os.environ.update(
    SUPABASE_URL="postgresql://postgres@localhost/postgres",
    PGPASSWORD="test",
    DISCORD_WEBHOOK="https://discord.invalid/webhook-secret",
    BACKUP_PASSPHRASE=PASSPHRASE,
)

import backup  # noqa: E402  (reads its settings from the environment)

real_run = subprocess.run
# Random hex, so the encrypted file stays above the minimum size.
DUMP = b"-- data\n" + random.Random(1).randbytes(40_000).hex().encode()


class BackupTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = Path(folder.name)
        self.results = {
            "pg_dump": subprocess.CompletedProcess([], 0, DUMP, b""),
            "pg_dumpall": subprocess.CompletedProcess([], 0, b"-- roles\n", b""),
        }
        self.commands = {}
        self.patch(backup, "BACKUP_DIR", self.dir)
        self.patch(backup, "STATUS_FILE", self.dir / ".backup_status.json")
        self.patch(backup.subprocess, "run", self.run_command)
        self.post = self.patch(backup.requests, "post", mock.Mock(return_value=mock.Mock(ok=True)))
        self.print = self.patch(backup, "print", mock.Mock(), create=True)
        self.patch(backup, "PING_URL", "https://monitor.invalid/ping-secret")
        self.patch(backup.time, "sleep", mock.Mock())

    def patch(self, target, name, value, **options):
        patcher = mock.patch.object(target, name, value, **options)
        self.addCleanup(patcher.stop)
        return patcher.start()

    def run_command(self, command, **options):
        self.commands[command[0]] = command
        if command[0] in self.results:
            return self.results[command[0]]
        return real_run(command, **options)

    def files(self):
        return sorted(f.name for f in self.dir.iterdir() if not f.name.startswith(".backup_status"))

    def status(self):
        return json.loads((self.dir / ".backup_status.json").read_text())

    def discord_text(self):
        return " ".join(str(call.kwargs["json"]) for call in self.post.call_args_list if "json" in call.kwargs)

    def pings(self):
        return [call.args[0] for call in self.post.call_args_list if "monitor.invalid" in call.args[0]]

    def test_a_backup_holds_roles_and_data(self):
        backup.run_backup()
        [name] = self.files()
        self.assertRegex(name, r"^streamwizard-.*\.sql\.gz\.gpg$")
        plain = real_run(
            ["gpg", "--batch", "--pinentry-mode", "loopback", "--passphrase", PASSPHRASE, "--decrypt", str(self.dir / name)],
            capture_output=True,
        ).stdout
        self.assertEqual(gzip.decompress(plain), b"-- roles\n" + DUMP)
        self.assertTrue(self.status()["success"])

    def test_a_failed_notification_keeps_the_backup(self):
        self.post.side_effect = requests.ConnectionError("no route to https://discord.invalid/webhook-secret")
        backup.run_backup()
        self.assertEqual(len(self.files()), 1)
        self.assertTrue(self.status()["success"])
        self.assertNotIn("webhook-secret", str(self.print.call_args_list))

    def test_a_failed_dump_is_reported_and_leaves_no_file(self):
        self.results["pg_dump"] = subprocess.CompletedProcess([], 1, b"", b"connection refused")
        backup.run_backup()
        self.assertEqual(self.files(), [])
        self.assertFalse(self.status()["success"])
        self.assertIn("connection refused", self.discord_text())

    def test_a_failed_dump_and_notification_do_not_stop_the_scheduler(self):
        self.results["pg_dump"] = subprocess.CompletedProcess([], 1, b"", b"connection refused")
        self.post.side_effect = requests.ConnectionError()
        backup.run_backup()
        self.assertFalse(self.status()["success"])

    def test_a_failed_role_dump_keeps_the_data_and_is_reported(self):
        self.results["pg_dumpall"] = subprocess.CompletedProcess([], 1, b"", b"permission denied")
        backup.run_backup()
        self.assertEqual(len(self.files()), 1)
        self.assertTrue(self.status()["success"])
        self.assertIn("roles", self.status()["warning"])
        self.assertIn("permission denied", self.discord_text())

    def test_roles_are_dumped_without_their_passwords(self):
        backup.run_backup()
        self.assertIn("--no-role-passwords", self.commands["pg_dumpall"])

    def test_a_connection_needs_a_checked_certificate(self):
        self.patch(backup, "SUPABASE_URL", "postgresql://postgres@db.test/postgres?sslmode=disable")
        backup.run_backup()
        for command in ("pg_dump", "pg_dumpall"):
            self.assertRegex(self.commands[command][-1], r"\?sslmode=disable&sslmode=verify-full&sslrootcert=.*supabase-ca\.crt$")

    def test_a_refused_certificate_says_where_to_look(self):
        self.results["pg_dump"] = subprocess.CompletedProcess([], 1, b"", b"SSL error: certificate verify failed")
        backup.run_backup()
        self.assertIn("Certificate check in the README", self.discord_text())

    def test_a_failed_cleanup_keeps_the_new_backup(self):
        self.patch(backup, "prune_backups", mock.Mock(side_effect=OSError("read-only share")))
        backup.run_backup()
        self.assertEqual(len(self.files()), 1)
        self.assertTrue(self.status()["success"])
        self.assertIn("read-only share", self.status()["warning"])

    def test_a_good_backup_pings_the_outside_monitor(self):
        backup.run_backup()
        self.assertEqual(self.pings(), ["https://monitor.invalid/ping-secret"])

    def test_a_failed_backup_tells_the_outside_monitor(self):
        self.results["pg_dump"] = subprocess.CompletedProcess([], 1, b"", b"connection refused")
        backup.run_backup()
        self.assertEqual(self.pings(), ["https://monitor.invalid/ping-secret/fail"])

    def test_a_folder_that_cannot_be_written_to_is_reported(self):
        # A file where the folder should be: the tests run as root, who may write anywhere.
        folder = self.dir / "a-file" / "backups"
        folder.parent.touch()
        self.patch(backup, "BACKUP_DIR", folder)
        self.patch(backup, "STATUS_FILE", folder / ".backup_status.json")
        backup.run_backup()
        self.assertIn("Backup Failed", self.discord_text())
        self.assertEqual(self.pings(), ["https://monitor.invalid/ping-secret/fail"])

    def test_a_ping_that_does_not_arrive_is_tried_again_and_keeps_its_address_secret(self):
        self.post.side_effect = requests.ConnectionError("no route to https://monitor.invalid/ping-secret")
        backup.run_backup()
        self.assertEqual(len(self.pings()), 3)
        self.assertTrue(self.status()["success"])
        self.assertNotIn("ping-secret", str(self.print.call_args_list))

    def test_without_a_monitor_every_message_says_so(self):
        self.patch(backup, "PING_URL", "")
        backup.run_backup()
        self.assertEqual(self.pings(), [])
        self.assertIn("No outside monitor is set", self.discord_text())

    def test_an_almost_empty_backup_fails(self):
        self.results["pg_dump"] = subprocess.CompletedProcess([], 0, b"--", b"")
        backup.run_backup()
        self.assertEqual(self.files(), [])
        self.assertFalse(self.status()["success"])

    def earlier_backups(self, size_percents, days=None):
        """Backups from the days before, as a percentage of the size a new one gets."""
        backup.run_backup()
        [name] = self.files()
        size = (self.dir / name).stat().st_size
        (self.dir / name).unlink()
        self.post.reset_mock()
        for day, percent in zip(days or range(1, 99), size_percents):
            made = datetime.now() - timedelta(days=day)
            (self.dir / f"streamwizard-{made:%Y-%m-%d}_01-00.sql.gz.gpg").write_bytes(bytes(size * percent // 100))

    def test_a_much_smaller_backup_is_kept_with_a_warning(self):
        self.earlier_backups([250, 250, 250])
        backup.run_backup()
        self.assertEqual(len(self.files()), 4)
        self.assertTrue(self.status()["success"])
        self.assertIn("much smaller than usual", self.status()["warning"])
        self.assertIn("much smaller than usual", self.discord_text())
        self.assertEqual(self.pings(), ["https://monitor.invalid/ping-secret"])

    def test_a_size_drop_does_not_hide_another_warning(self):
        self.earlier_backups([250, 250, 250])
        self.results["pg_dumpall"] = subprocess.CompletedProcess([], 1, b"", b"permission denied")
        backup.run_backup()
        self.assertIn("permission denied", self.status()["warning"])
        self.assertIn("much smaller than usual", self.status()["warning"])

    def test_a_normal_size_gives_no_warning(self):
        self.earlier_backups([190, 190, 190])
        backup.run_backup()
        self.assertEqual(self.status()["warning"], "")

    def test_one_large_backup_does_not_change_the_usual_size(self):
        self.earlier_backups([100, 900, 100])
        backup.run_backup()
        self.assertEqual(self.status()["warning"], "")

    def test_too_few_recent_backups_give_no_warning(self):
        self.earlier_backups([250, 250, 250, 250], days=[1, 7, 8, 9])
        backup.run_backup()
        self.assertEqual(self.status()["warning"], "")

    def test_pruning_keeps_recent_days_then_weeks_then_months(self):
        now = datetime.now()
        ages = range(0, 200)
        for age in ages:
            (self.dir / f"streamwizard-{now - timedelta(days=age):%Y-%m-%d}_01-00.sql.gz.gpg").touch()
        backup.prune_backups()
        kept = sorted((now.date() - datetime.strptime(name[13:23], "%Y-%m-%d").date()).days for name in self.files())
        self.assertEqual(kept[:8], list(range(0, 8)))
        # The rest is one per week for 4 weeks and one per month for 90 days.
        older = kept[8:]
        self.assertTrue(4 <= len(older) <= 9, older)
        self.assertLessEqual(max(older), 90)
        self.assertGreaterEqual(max(older), 55)


class CheckTest(unittest.TestCase):
    """check_supabase_backup, installed as a link like its README says."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = Path(folder.name)
        (self.dir / "repo").mkdir()
        (self.dir / "nas").mkdir()
        shutil.copy(Path(__file__).with_name("check_supabase_backup"), self.dir / "repo")
        self.check = self.dir / "local_check"
        self.check.symlink_to(self.dir / "repo" / "check_supabase_backup")

    def run_check(self):
        return subprocess.run([sys.executable, self.check], capture_output=True, text=True, check=True).stdout

    def env(self, text):
        (self.dir / "repo" / ".env").write_text(text)

    def test_reads_the_folder_the_backup_writes_to(self):
        self.env(f"PGPASSWORD=a=b\nBACKUP_HOST_DIR='{self.dir}/nas'\n")
        self.assertRegex(self.run_check(), "^2 .*no status file in .*/nas")
        status = {"success": True, "message": "fine", "size_mb": 1, "timestamp": datetime.now().isoformat()}
        (self.dir / "nas" / ".backup_status.json").write_text(json.dumps(status))
        self.assertRegex(self.run_check(), "^0 Supabase_Backup size_mb=1 OK: fine")

    def test_a_failure_is_one_line(self):
        self.env(f"BACKUP_HOST_DIR={self.dir}/nas\n")
        status = {"success": False, "message": "no connection\n\nWhat to do: look\n", "timestamp": datetime.now().isoformat()}
        (self.dir / "nas" / ".backup_status.json").write_text(json.dumps(status))
        self.assertRegex(self.run_check(), r"^2 Supabase_Backup .* no connection What to do: look\n$")

    def test_an_unknown_folder_is_critical(self):
        self.assertRegex(self.run_check(), "^2 .*no BACKUP_HOST_DIR")
        self.env("# BACKUP_HOST_DIR=/somewhere\n")
        self.assertRegex(self.run_check(), "^2 .*no BACKUP_HOST_DIR")


if __name__ == "__main__":
    unittest.main()

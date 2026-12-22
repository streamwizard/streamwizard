#!/usr/bin/env python3
"""Unit tests for rig.py (SWIRL-215): redaction, command chains, usage.

Runs in the rig image build (python3 -m unittest) and on a host without
python3-websockets (a stub stands in for it):

    python3 plugins/obs/docker/rig/test_rig.py
"""

import io
import os
import sys
import types
import unittest
from contextlib import redirect_stderr, redirect_stdout

HERE = os.path.dirname(os.path.abspath(__file__))
CLIENT = os.environ.get("SWIRL_RIG_CLIENT_DIR") or (
    "/opt/swirl-test" if os.path.exists("/opt/swirl-test/load_test.py") else os.path.join(HERE, "..", "test")
)
os.environ["SWIRL_RIG_CLIENT_DIR"] = CLIENT
try:
    import websockets  # noqa: F401
except ImportError:
    stub = types.ModuleType("websockets")
    stub.exceptions = types.SimpleNamespace(InvalidHandshake=Exception)
    sys.modules["websockets"] = stub
sys.path.insert(0, HERE)
import rig  # noqa: E402

KEY = "ok_live_0123456789abcdefSECRET"
URL = f"srt://ingest:9000?streamid={KEY}&latency=300000"


class RedactTest(unittest.TestCase):
    def setUp(self):
        self.saved = {k: os.environ.get(k) for k in ("SWIRL_RIG_SRT_URL", "SWIRL_RIG_OUTPUT_KEY", "SWIRL_RIG_WS_PASSWORD")}
        os.environ["SWIRL_RIG_SRT_URL"] = URL
        os.environ["SWIRL_RIG_OUTPUT_KEY"] = KEY
        os.environ["SWIRL_RIG_WS_PASSWORD"] = "hunter2-pw"

    def tearDown(self):
        for k, v in self.saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def test_url_key_and_password_are_gone(self):
        line = f"error opening {URL}; key {KEY}; pw hunter2-pw"
        out = rig.redact(line)
        self.assertNotIn(KEY, out)
        self.assertNotIn("hunter2-pw", out)
        self.assertNotIn("streamid=ok_", out)
        self.assertIn("<redacted>", out)

    def test_any_streamid_is_redacted(self):
        # A key the driver does not know (another source's) still goes.
        out = rig.redact("[ffmpeg_source] open srt://x:1?streamid=other_key_42&latency=1 failed")
        self.assertEqual(out, "[ffmpeg_source] open srt://x:1?streamid=<redacted>&latency=1 failed")
        out = rig.redact("STREAMID=AbC123 'streamid=q1w2e3'")
        self.assertNotIn("AbC123", out)
        self.assertNotIn("q1w2e3", out)

    def test_say_and_fail_output_are_redacted(self):
        buf = io.StringIO()
        with redirect_stdout(buf):
            rig.say(f"url {URL}")
        self.assertNotIn(KEY, buf.getvalue())

    def test_logs_out_writes_redacted_copies(self):
        import tempfile

        with tempfile.TemporaryDirectory() as d:
            src = os.path.join(d, "cfg", "logs")
            os.makedirs(src)
            with open(os.path.join(src, "2026-11-26 20-00-00.txt"), "w") as f:
                f.write(f"info: Media source open failed: {URL}\nplain line\n")
            saved_cfg, saved_run = rig.CFG, rig.RUN
            rig.CFG, rig.RUN = os.path.join(d, "cfg"), os.path.join(d, "run")
            try:
                out = os.path.join(d, "out")
                with redirect_stdout(io.StringIO()):
                    rig.cmd_logs(types.SimpleNamespace(out=out, tail=0))
                with open(os.path.join(out, "2026-11-26 20-00-00.txt")) as f:
                    text = f.read()
                buf = io.StringIO()
                with redirect_stdout(buf):
                    rig.cmd_logs(types.SimpleNamespace(out="", tail=1))
            finally:
                rig.CFG, rig.RUN = saved_cfg, saved_run
            self.assertNotIn(KEY, text)
            self.assertIn("plain line", text)
            self.assertEqual(buf.getvalue().strip(), "plain line")


class ChainTest(unittest.TestCase):
    def test_split_chain(self):
        self.assertEqual(
            rig.split_chain(["scene", "--srt-now", "+", "wait-live", "+", "record", "60", "+", "quit"]),
            [["scene", "--srt-now"], ["wait-live"], ["record", "60"], ["quit"]],
        )
        self.assertEqual(rig.split_chain(["+", "stats", "+"]), [["stats"]])
        self.assertEqual(rig.split_chain([]), [])

    def test_bad_usage_fails_before_any_action(self):
        with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as e:
            rig.main(["stats", "+", "record", "not-a-number"])
        self.assertEqual(e.exception.code, 2)

    def test_parse_side(self):
        self.assertEqual(rig.parse_side("plugin", "plugin"), ("plugin", None))
        self.assertEqual(rig.parse_side("file:/media/a.mp4", "srt"), ("file", "/media/a.mp4"))
        with self.assertRaises(SystemExit):
            rig.parse_side("srt", "plugin")

    def test_tracks(self):
        self.assertEqual(rig.tracks(2), {"1": False, "2": True, "3": False, "4": False, "5": False, "6": False})


class ExchangeCheckTest(unittest.TestCase):
    """SWIRL-223: the log parsing and secret scan of exchange_check.py."""

    def test_self_test_cases(self):
        import exchange_check

        for name, passed in exchange_check.self_test():
            with self.subTest(name):
                self.assertTrue(passed, name)

    def test_dev_mode_first_and_restart(self):
        import exchange_check

        lines = [
            "10:00:00.000: [streamwizard-live] plugin client started: session 1111111111111111, ingest x",
            "10:00:30.000: [streamwizard-live] plugin connection lost: the ingest is silent",
            "10:00:40.000: [streamwizard-live] plugin client started: session 2222222222222222, ingest x",
            "10:00:40.100: [streamwizard-live] plugin connection restarted with new credentials",
        ]
        ok, _, extra = exchange_check.analyse("first", lines, dev=True)
        self.assertTrue(ok)
        self.assertEqual(extra, "session=1111111111111111")
        ok, _, _ = exchange_check.analyse("first", lines)  # exchange mode wants `received`
        self.assertFalse(ok)
        ok, _, extra = exchange_check.analyse("restart", lines, 1, "1111111111111111", dev=True)
        self.assertTrue(ok)
        self.assertEqual(extra, "session=2222222222222222")


class UdpRelayTest(unittest.TestCase):
    """SWIRL-223: udp_relay.py on loopback, an echo server as the ingest."""

    def test_parse(self):
        import udp_relay

        self.assertEqual(udp_relay.parse_spec("127.0.0.1:7001=ingest:7001"),
                         (("127.0.0.1", 7001), ("ingest", 7001)))
        for bad in ("127.0.0.1:7001", "a:1=b", "a:0=b:1", "a:x=b:1"):
            with self.assertRaises(ValueError):
                udp_relay.parse_spec(bad)

    def test_each_client_gets_its_own_answers(self):
        import socket
        import threading

        import udp_relay

        echo = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        echo.bind(("127.0.0.1", 0))
        echo.settimeout(0.2)
        stop = threading.Event()
        seen = set()

        def serve():
            while not stop.is_set():
                try:
                    data, src = echo.recvfrom(2048)
                except socket.timeout:
                    continue
                seen.add(src)
                echo.sendto(b"re:" + data, src)

        with redirect_stdout(io.StringIO()):
            relay = udp_relay.Relay(("127.0.0.1", 0), ("127.0.0.1", echo.getsockname()[1]))

            def run():
                while not stop.is_set():
                    relay.step(0.05)

            threads = [threading.Thread(target=serve, daemon=True), threading.Thread(target=run, daemon=True)]
            for t in threads:
                t.start()
            clients = []
            try:
                for name in (b"a", b"b"):
                    c = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                    c.bind(("127.0.0.1", 0))
                    c.settimeout(2)
                    clients.append(c)
                    for i in range(3):
                        c.sendto(name + str(i).encode(), relay.listen)
                        self.assertEqual(c.recvfrom(2048)[0], b"re:" + name + str(i).encode())
            finally:
                stop.set()
                for t in threads:
                    t.join(2)
                for c in clients:
                    c.close()
                echo.close()
        # Two clients, two upstream addresses at the "ingest".
        self.assertEqual(len(seen), 2)
        self.assertEqual(relay.up, 6)
        self.assertEqual(relay.down, 6)


if __name__ == "__main__":
    unittest.main()

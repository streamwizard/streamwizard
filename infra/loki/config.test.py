"""Checks config.alloy against the files it has to agree with.

Usage: python3 infra/loki/config.test.py
"""

import pathlib
import re
import unittest

here = pathlib.Path(__file__).parent
root = here.parents[1]
config = (here / "config.alloy").read_text()

RULE = re.compile(r'regex\s*=\s*"([^"]+)"\s*target_label\s*=\s*"(service|env)"\s*replacement\s*=\s*"([^"]+)"')
# The switcher's app folder and its name in the logs differ.
APP = {"switcher": "obs-auto-switcher"}


def redaction(text):
    """The secret masking, from its first line to the next block."""
    return text[text.index('loki.process "redact"') : text.index('loki.write "local"')]


class Config(unittest.TestCase):
    def test_the_names_are_those_of_the_telegraf_table(self):
        star = {}
        exec((root / "infra/telegraf/host/apps.star").read_text(), star)
        rows = {}
        for name, label, value in RULE.findall(config):
            rows.setdefault(name, {})[label] = value
        self.assertEqual(len(rows), 6)
        for name, row in rows.items():
            self.assertEqual((APP.get(row["service"], row["service"]), row["env"]), star["APPS"].get(name), name)

    def test_web_admin_asks_for_these_services(self):
        source = (root / "apps/web-admin/src/lib/live-diagnostics/log-format.ts").read_text()
        asked = set(re.findall(r'"([^"]+)"', re.search(r"LOKI_SERVICES = \[(.*?)\]", source).group(1)))
        self.assertLessEqual({value for _, label, value in RULE.findall(config) if label == "service"}, asked)

    def test_secrets_are_masked_as_in_the_full_stack(self):
        local = (root / "infra/docker/full-stack/logs/config.alloy").read_text()
        self.assertEqual(redaction(config), redaction(local))


unittest.main()

"""Tests apps.star. Starlark is close enough to Python to load the file as it is.

Usage: python3 infra/telegraf/host/apps.test.py
"""

import pathlib
import unittest

star = {}
exec((pathlib.Path(__file__).parent / "apps.star").read_text(), star)


class Metric:
    def __init__(self, name, tags):
        self.name = name
        self.tags = tags
        self.fields = {"usage": 1}


def tagged(tags, name="docker_container_mem"):
    """The tags that are left, with the container running."""
    metric = star["apply"](Metric(name, {"container_status": "running", **tags}))
    return {key: metric.tags.get(key) for key in ("service", "app", "env")} | {"left": sorted(set(metric.tags) - {"service", "app", "env", "container_status"})}


def compose(service, **labels):
    return {"container_name": f"stack-abc-{service}-1", "com.docker.compose.service": service, **labels}


class Apps(unittest.TestCase):
    def test_the_workflow_stack_is_known_by_its_environment(self):
        for service in ("workflow-engine", "workflow-redis"):
            for env in ("prod", "staging"):
                self.assertEqual(
                    tagged(compose(service, **{"org.streamwizard.env": env})),
                    {"service": f"stack-abc-{service}-1", "app": service, "env": env, "left": []},
                )

    def test_a_workflow_stack_without_the_label_is_other(self):
        self.assertEqual(
            tagged(compose("workflow-engine")),
            {"service": "stack-abc-workflow-engine-1", "app": "stack-abc-workflow-engine-1", "env": "other", "left": []},
        )

    def test_a_shared_compose_service_needs_no_label(self):
        self.assertEqual(tagged(compose("host-telegraf"))["env"], "shared")

    def test_an_unknown_compose_service_is_other_whatever_its_label_says(self):
        self.assertEqual(tagged(compose("something-else", **{"org.streamwizard.env": "prod"}))["env"], "other")

    def test_a_dokploy_app_comes_from_the_table(self):
        service, (app, env) = next(iter(star["APPS"].items()))
        self.assertEqual(tagged({"com.docker.swarm.service.name": service, "container_name": f"{service}.1.x"}), {"service": service, "app": app, "env": env, "left": []})


if __name__ == "__main__":
    unittest.main()

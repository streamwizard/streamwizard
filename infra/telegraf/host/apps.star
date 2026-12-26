# Tags every container on the Dokploy host with the app it runs and the
# environment it belongs to. Dokploy's service names carry neither (staging
# rest-api is "app-compress-multi-byte-microchip-3eedas"), so the mapping is a
# static table.
#
# Tags written:
#   service  swarm service name, or the container name for compose and plain
#            containers. Stable across deploys and restarts.
#   app      monorepo app directory name (rest-api, web-overlay, ...), a short
#            name for shared infra, or the service name for everything else.
#   env      prod | staging | shared | other.
#
# The Traefik request metrics get the same three tags, from the service label.
#
# Dokploy gives a recreated application a new random suffix. When that
# happens the service shows up as env "other" until its row here is updated.

APPS = {
    # prod
    "streamwizard-restapi-13udoq": ("rest-api", "prod"),
    "streamwizard-websocket-5w7efr": ("ws-server", "prod"),
    "streamwizard-overlay-v6lfaw": ("web-overlay", "prod"),
    "streamwizard-streamwizard-q6z6vf": ("web-streamwizard", "prod"),
    "streamwizard-admin-control-panel-thvw91": ("web-admin", "prod"),
    "streamwizard-streamwizardbot-otvppx": ("streamwizard-bot", "prod"),
    "streamwizard-alert-worker-vuzelm": ("alert-worker", "prod"),
    "streamwizard-discord-bot-1aipht": ("discord-bot", "prod"),
    "streamwizard-obs-auto-switcher-hx1sui": ("obs-auto-switcher", "prod"),
    "streamwizard-telegraf-fc3qxa": ("supabase-telegraf", "prod"),
    # staging
    "app-compress-multi-byte-microchip-3eedas": ("rest-api", "staging"),
    "app-index-virtual-sensor-b6p3ph": ("ws-server", "staging"),
    "app-reboot-primary-application-qmbe2f": ("web-overlay", "staging"),
    "app-connect-primary-circuit-6zm935": ("web-streamwizard", "staging"),
    "streamwizard-admin-control-panel-meo3yc": ("web-admin", "staging"),
    "app-reboot-auxiliary-driver-njgrqr": ("streamwizard-bot", "staging"),
    "streamwizard-alertworker-xparwj": ("alert-worker", "staging"),
    "streamwizard-discord-bot-1rs1qa": ("discord-bot", "staging"),
    "streamwizard-staging-auto-switcher-dnsbxu": ("obs-auto-switcher", "staging"),
    "streamwizard-staging-workflow-engine-i3vyt1": ("workflow-engine", "staging"),
    # shared: one instance serves both environments
    "dokploy": ("dokploy", "shared"),
    "dokploy-postgres": ("dokploy-postgres", "shared"),
    "dokploy-traefik": ("traefik", "shared"),
    "streamwizard-influxdb-eqyrcm-influxdb-1": ("influxdb", "shared"),
}

# Compose service names that are ours whatever Dokploy names the stack. None: the
# stack runs once per environment, and its containers say which in ENV_LABEL
# (prod or staging). Without the label they are env "other".
COMPOSE_SERVICES = {
    "host-telegraf": "shared",
    "workflow-redis": None,
}
ENV_LABEL = "org.streamwizard.env"

# Traefik services that are not a Dokploy application: compose stacks get
# their name from the stack, and the panel has a fixed one.
TRAEFIK_PREFIXES = {
    "streamwizard-influxdb-eqyrcm": ("influxdb", "shared"),
    "dokploy-service-app": ("dokploy", "shared"),
}

SWARM_SERVICE = "com.docker.swarm.service.name"
COMPOSE_SERVICE = "com.docker.compose.service"

# Tags that change on every deploy. Keeping them would start a new series for
# every measurement each time a container is replaced.
PER_CONTAINER_TAGS = ["container_name", "container_image", "container_version"]

# Traefik names a Dokploy application's service "<application>-service-<n>@file".
# Returns the application name, which is the swarm service name the container
# metrics use, so both can be joined on the service tag.
def traefik_service(label):
    name = label.split("@")[0]
    cut = name.rfind("-service-")
    if cut > 0 and name[cut + len("-service-"):].isdigit():
        return name[:cut]
    return name

def tag_traefik(metric):
    label = metric.tags.get("service")
    if not label:
        # Entrypoint totals and open connections belong to no app.
        return metric
    service = traefik_service(label)
    found = APPS.get(service)
    if not found:
        for prefix, target in TRAEFIK_PREFIXES.items():
            if service.startswith(prefix):
                found = target
                break
    app, env = found or (service, "other")
    metric.tags["service"] = service
    metric.tags["app"] = app
    metric.tags["env"] = env
    return metric

# The app and env of a compose service, or None when it isn't ours.
def compose_app(compose_service, env_label):
    if compose_service not in COMPOSE_SERVICES:
        return None
    env = COMPOSE_SERVICES[compose_service] or env_label
    return (compose_service, env) if env else None

def apply(metric):
    name = metric.name
    if name == "traefik":
        return tag_traefik(metric)
    if name == "docker_swarm":
        service = metric.tags.get("service_name")
        compose_service = None
    elif name.startswith("docker_container_"):
        service = metric.tags.get(SWARM_SERVICE) or metric.tags.get("container_name")
        compose_service = metric.tags.get(COMPOSE_SERVICE)
    else:
        return metric

    if not service:
        return metric

    app, env = APPS.get(service) or compose_app(compose_service, metric.tags.get(ENV_LABEL)) or (service, "other")
    metric.tags["service"] = service
    metric.tags["app"] = app
    metric.tags["env"] = env

    for tag in (SWARM_SERVICE, COMPOSE_SERVICE, ENV_LABEL, "service_name", "service_id", "service_mode"):
        metric.tags.pop(tag, None)

    if name == "docker_swarm":
        return metric

    # State and health keep the container name, so a stopped task (exit code,
    # OOM kill) stays visible next to the task that replaced it.
    if name in ("docker_container_status", "docker_container_health"):
        metric.tags.pop("container_image", None)
        metric.tags.pop("container_version", None)
        return metric

    # Usage only means something for a running container. A stopped one
    # reports zeros, which would overwrite the live values of its service.
    if metric.tags.get("container_status") != "running":
        return None
    for tag in PER_CONTAINER_TAGS:
        metric.tags.pop(tag, None)
    metric.fields.pop("container_id", None)
    if not metric.fields.keys():
        return None
    return metric

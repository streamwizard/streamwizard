# switcher

The auto switcher service. It listens to the state of every stream and changes the OBS scene when a connection drops.

The decisions come from [`switcher-core`](../switcher-core). This service gets the data and carries the decisions out.

## Run it

```bash
cargo run -p switcher
```

| Variable | What it is |
|---|---|
| `WS_SERVER_URL` | Address of `ws-server`. Required |
| `REST_API_URL` | Address of `rest-api`. Required |
| `WS_SERVICE_SIGNING_JWK` | The key of this service (secret). Required |
| `NODE_ENV` | `staging` or `production`: goes into every token, so the other environment refuses it |
| `SWITCHER_DRY_RUN` | On by default: it only logs what it would do. Set to `0` to really switch scenes |
| `SWITCHER_HEALTH_LISTEN` | Where the health check answers. Default `127.0.0.1:8097` |

Part of [StreamWizard Live](../../docs/live/README.md). Run the tests from the main folder:

```bash
cargo test -p switcher
```

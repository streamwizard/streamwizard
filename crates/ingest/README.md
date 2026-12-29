# ingest

The server your stream arrives at. It takes video from phones and passes it on to OBS.

**In:** our own protocol, SRT and SRTLA. **Out:** SRT, and our [OBS plugin](../../plugins/obs/README.md).

If your connection drops, the ingest server keeps the output going, so OBS doesn't lose the stream.

## Run it

You need `libsrt` on your computer. From the main folder:

```bash
cargo run -p ingest -- serve
```

| Port (UDP) | For |
|---|---|
| 7000 | Phones, with our own protocol |
| 9000 | SRT, for OBS to read |
| 7001 | The OBS plugin |
| 8888 | SRT senders. Off until you set `SWL_SRT_INPUT` |
| 5000 | SRTLA senders. Off until you set `SWL_SRTLA_LISTEN` |

Settings start with `SWL_` and are read in [`src/config.rs`](./src/config.rs). The easiest way to try everything together is Docker: see [infra/docker](../../infra/docker/README.md).

More: [how the ingest server works](../../docs/live/architecture/05-ingest-overview.md).

Part of [StreamWizard Live](../../docs/live/README.md). Run the tests from the main folder:

```bash
cargo test -p ingest
```

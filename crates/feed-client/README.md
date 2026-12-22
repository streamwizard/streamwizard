# feed-client

The OBS plugin's side of its connection to the ingest server. It asks for a feed and hands the video and audio to the plugin.

It is kept small on purpose, because it is built into the OBS plugin. The plugin reaches it through [`ffi`](../ffi/README.md).

More: [how the plugin connection works](../../docs/live/architecture/11-obs-plugin-transport.md).

Part of [StreamWizard Live](../../docs/live/README.md). Run the tests from the main folder:

```bash
cargo test -p feed-client
```

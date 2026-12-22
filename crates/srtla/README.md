# srtla

The receiving side of SRTLA: it turns several connections (say, two phone networks) back into one SRT stream.

There is no network code in here, only the rules. The sockets are in [`ingest`](../ingest).

SRTLA was designed by the [BELABOX](https://github.com/BELABOX/srtla) project. This is our own receiver for it. Thanks to them for keeping it open.

Part of [StreamWizard Live](../../docs/live/README.md). Run the tests from the main folder:

```bash
cargo test -p srtla
```

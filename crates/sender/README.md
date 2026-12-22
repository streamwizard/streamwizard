# sender

The phone side of a stream. It takes video and audio frames and sends them to the ingest server over one or more connections.

- Spreads the packets out, so a big frame doesn't choke the connection.
- Sends lost packets again.
- Follows the bitrate the ingest server asks for.
- Asks for a new session when the ingest server stops answering.

The Android app uses it through [`phone-ffi`](../phone-ffi/README.md).

Part of [StreamWizard Live](../../docs/live/README.md). Run the tests from the main folder:

```bash
cargo test -p sender
```

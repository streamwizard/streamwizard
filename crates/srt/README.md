# srt

A small and safe way to use [SRT](https://github.com/Haivision/srt) from Rust. Live mode only.

It uses the `libsrt` that is installed on your system, so install that first.

- `SrtListener` waits for callers and can refuse one by its stream id.
- `SrtSocket` is one open connection.

Thanks to Haivision and the SRT Alliance for making SRT and keeping it open. `libsrt` itself is MPL-2.0.

Part of [StreamWizard Live](../../docs/live/README.md). Run the tests from the main folder:

```bash
cargo test -p srt
```

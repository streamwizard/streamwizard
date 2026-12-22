# switcher-core

The brain of the auto switcher. It decides when OBS should change scene: when your connection drops, and when it is back.

It only decides. It has no clock, no network and no logs: you give it what happened, and it answers with what to do. That makes it easy to test. The service that carries it out is [`switcher`](../switcher).

More: [how the auto switcher works](../../docs/live/architecture/17-auto-switcher.md).

Part of [StreamWizard Live](../../docs/live/README.md). Run the tests from the main folder:

```bash
cargo test -p switcher-core
```

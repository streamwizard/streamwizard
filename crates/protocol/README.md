# protocol

The language the phone, the ingest server and the OBS plugin speak to each other. It runs on UDP.

- **Packets:** what the bytes look like, and how to read and write them.
- **Encryption:** every packet is encrypted, and a copied packet is refused.
- **Repair:** lost packets are sent again, or rebuilt from the others.

There is no network code in here, only the rules. How it works: [the protocol](../../docs/live/architecture/04-protocol-core.md) and [repairing lost packets](../../docs/live/architecture/04-reliability.md).

Part of [StreamWizard Live](../../docs/live/README.md). Run the tests from the main folder:

```bash
cargo test -p protocol
```

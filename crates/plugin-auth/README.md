# plugin-auth

Signs the OBS plugin in. It trades the plugin's token for a short session, renews it and ends it.

It only talks over HTTPS, and it wipes tokens from memory after use. The plugin reaches it through [`ffi`](../ffi/README.md).

Part of [StreamWizard Live](../../docs/live/README.md). Run the tests from the main folder:

```bash
cargo test -p plugin-auth
```

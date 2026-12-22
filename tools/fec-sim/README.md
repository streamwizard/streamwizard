# fec-sim

A research tool. It answers one question: when packets get lost, is it better to send them again, or to send spare data up front?

The answer shaped [the protocol](../../docs/live/architecture/04-reliability.md). It is not part of the product. From this folder:

```bash
cargo run --release -- sim --quick
```

| Command | What it does |
|---|---|
| `sim` | Simulates bad connections and prints a table |
| `bench` | Measures how fast the repair code is |
| `verify` | Checks that the simulation matches the real code |

Our own results are in [`results/`](./results).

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
| `bench-rs` | Measures only the Reed-Solomon encode, with the phone's block sizes |
| `pace [secs] [k] [m]` | Encodes at 6 Mbit/s as the phone would and prints how busy it was |
| `verify` | Checks the simulation's decode rules against real codec libraries |

Our own results are in [`results/`](./results).

# fec-sim results

Loss models (time-based; mean loss of the GE part, share of time in drops):

| Model | Mean good ms | Mean bad ms | p good | p bad | Mean loss | Drops |
|---|---|---|---|---|---|---|
| U1 uniform 1% | 1 | 0 | 0.01 | 0 | 1.00 % | - |
| U5 uniform 5% | 1 | 0 | 0.05 | 0 | 5.00 % | - |
| GE-short 5ms bursts | 495 | 5 | 0 | 1 | 1.00 % | - |
| GE-med 20ms bursts | 980 | 20 | 0.001 | 1 | 2.10 % | - |
| GE-long 60ms bursts | 1940 | 60 | 0.001 | 0.8 | 2.50 % | - |
| GE-heavy 30ms/300ms | 300 | 30 | 0.005 | 0.7 | 6.82 % | - |
| Drop200 /10s | 1 | 0 | 0.002 | 0 | 0.20 % | 200 ms every ~10 s (2 % of time) |
| Drop500 /10s | 1 | 0 | 0.002 | 0 | 0.20 % | 500 ms every ~10 s (5 % of time) |
| Drop1000 /10s | 1 | 0 | 0.002 | 0 | 0.20 % | 1000 ms every ~10 s (10 % of time) |

## E1: schemes x loss models (single link, RTT 60 ms, budget 2 s, 6 Mbit/s, 10 seeds x 120 s)

Residual = data packets not delivered by their release time, % of data packets. Frames lost and freeze with full NACK.
Overhead = parity (and with NACK: retransmit) bytes as % of media bytes. Delays = recovery time minus the time the packet would have arrived.

| Loss model | Scheme | Lost before repair % | Residual: FEC only | FEC + 1 NACK round | FEC + full NACK | Video frames lost /min | Freeze s/min | Parity % | Total overhead % (full) | FEC repair delay mean / p95 ms | NACK repair delay mean ms |
|---|---|---|---|---|---|---|---|---|---|---|---|
| U1 uniform 1% | none (NACK only) | 1.02 | 1.02 | 0.018 | 0.0002 | 0.00 | 0.00 | 0.0 | 1.1 | 0 / 0 | 108 |
| U1 uniform 1% | XOR row k=10 (10%) | 1.02 | 0.16 | 0.002 | 0 | 0.00 | 0.00 | 10.7 | 10.8 | 6 / 12 | 108 |
| U1 uniform 1% | XOR row k=5 (20%) | 1.01 | 0.12 | 0.004 | 0 | 0.00 | 0.00 | 23.3 | 23.3 | 3 / 6 | 110 |
| U1 uniform 1% | XOR col 10x10 (10%) | 1.02 | 0.17 | 0.002 | 0 | 0.00 | 0.00 | 10.2 | 10.4 | 85 / 160 | 139 |
| U1 uniform 1% | XOR 2D 10x10 (20%) | 1.02 | 0.081 | 0.002 | 0 | 0.00 | 0.00 | 20.0 | 20.0 | 16 / 80 | 108 |
| U1 uniform 1% | RS k<=20 10% | 1.02 | 0.090 | 0.002 | 0.0001 | 0.00 | 0.00 | 10.8 | 10.8 | 12 / 23 | 110 |
| U1 uniform 1% | RS k<=20 20% | 1.02 | 0.083 | 0.002 | 0 | 0.00 | 0.00 | 23.5 | 23.6 | 11 / 21 | 114 |
| U1 uniform 1% | RS k<=64 10% | 1.01 | 0.088 | 0.002 | 0 | 0.00 | 0.00 | 10.8 | 10.8 | 14 / 30 | 109 |
| U1 uniform 1% | RS k<=64 20% | 1.02 | 0.079 | 0.002 | 0.0001 | 0.00 | 0.00 | 23.3 | 23.3 | 13 / 28 | 113 |
| U5 uniform 5% | none (NACK only) | 5.03 | 5.03 | 0.50 | 0.0002 | 0.00 | 0.00 | 0.0 | 5.8 | 0 / 0 | 122 |
| U5 uniform 5% | XOR row k=10 (10%) | 5.04 | 2.18 | 0.23 | 0.0003 | 0.00 | 0.00 | 10.7 | 12.2 | 6 / 13 | 119 |
| U5 uniform 5% | XOR row k=5 (20%) | 5.05 | 1.33 | 0.14 | 0.0001 | 0.00 | 0.00 | 23.3 | 24.1 | 3 / 6 | 122 |
| U5 uniform 5% | XOR col 10x10 (10%) | 5.04 | 2.24 | 0.079 | 0.0006 | 0.25 | 0.01 | 10.2 | 12.5 | 84 / 160 | 170 |
| U5 uniform 5% | XOR 2D 10x10 (20%) | 5.02 | 0.48 | 0.046 | 0 | 0.00 | 0.00 | 20.0 | 20.2 | 41 / 158 | 124 |
| U5 uniform 5% | RS k<=20 10% | 5.03 | 1.62 | 0.18 | 0 | 0.00 | 0.00 | 10.8 | 11.6 | 12 / 23 | 121 |
| U5 uniform 5% | RS k<=20 20% | 5.03 | 0.48 | 0.045 | 0 | 0.00 | 0.00 | 23.5 | 23.7 | 12 / 22 | 122 |
| U5 uniform 5% | RS k<=64 10% | 5.02 | 1.56 | 0.17 | 0.0001 | 0.00 | 0.00 | 10.8 | 11.6 | 15 / 41 | 118 |
| U5 uniform 5% | RS k<=64 20% | 5.03 | 0.46 | 0.045 | 0.0001 | 0.00 | 0.00 | 23.3 | 23.5 | 14 / 32 | 121 |
| GE-short 5ms bursts | none (NACK only) | 1.00 | 1.00 | 0.024 | 0 | 0.00 | 0.00 | 0.0 | 1.1 | 0 / 0 | 115 |
| GE-short 5ms bursts | XOR row k=10 (10%) | 1.00 | 0.94 | 0.025 | 0 | 0.00 | 0.00 | 10.7 | 11.6 | 8 / 13 | 117 |
| GE-short 5ms bursts | XOR row k=5 (20%) | 0.99 | 0.91 | 0.022 | 0 | 0.00 | 0.00 | 23.3 | 24.1 | 4 / 6 | 119 |
| GE-short 5ms bursts | XOR col 10x10 (10%) | 1.00 | 0.25 | 0.004 | 0.0003 | 0.05 | 0.00 | 10.2 | 10.5 | 84 / 158 | 157 |
| GE-short 5ms bursts | XOR 2D 10x10 (20%) | 1.00 | 0.21 | 0.002 | 0 | 0.00 | 0.00 | 20.0 | 20.2 | 89 / 179 | 145 |
| GE-short 5ms bursts | RS k<=20 10% | 1.00 | 0.87 | 0.019 | 0 | 0.00 | 0.00 | 10.8 | 11.5 | 15 / 24 | 117 |
| GE-short 5ms bursts | RS k<=20 20% | 1.00 | 0.68 | 0.016 | 0 | 0.00 | 0.00 | 23.5 | 24.0 | 15 / 23 | 123 |
| GE-short 5ms bursts | RS k<=64 10% | 1.00 | 0.85 | 0.019 | 0 | 0.00 | 0.00 | 10.8 | 11.5 | 21 / 58 | 115 |
| GE-short 5ms bursts | RS k<=64 20% | 1.00 | 0.65 | 0.013 | 0 | 0.00 | 0.00 | 23.3 | 23.7 | 18 / 44 | 118 |
| GE-med 20ms bursts | none (NACK only) | 2.12 | 2.12 | 0.11 | 0 | 0.00 | 0.00 | 0.0 | 2.3 | 0 / 0 | 149 |
| GE-med 20ms bursts | XOR row k=10 (10%) | 2.13 | 2.02 | 0.11 | 0 | 0.00 | 0.00 | 10.7 | 12.8 | 7 / 13 | 151 |
| GE-med 20ms bursts | XOR row k=5 (20%) | 2.13 | 2.00 | 0.11 | 0 | 0.00 | 0.00 | 23.3 | 25.4 | 4 / 6 | 152 |
| GE-med 20ms bursts | XOR col 10x10 (10%) | 2.14 | 1.55 | 0.066 | 0 | 0.00 | 0.00 | 10.2 | 11.8 | 86 / 160 | 198 |
| GE-med 20ms bursts | XOR 2D 10x10 (20%) | 2.12 | 1.42 | 0.070 | 0 | 0.00 | 0.00 | 20.0 | 21.5 | 82 / 179 | 204 |
| GE-med 20ms bursts | RS k<=20 10% | 2.13 | 2.00 | 0.11 | 0 | 0.00 | 0.00 | 10.8 | 12.8 | 13 / 23 | 152 |
| GE-med 20ms bursts | RS k<=20 20% | 2.13 | 1.92 | 0.10 | 0 | 0.00 | 0.00 | 23.5 | 25.3 | 15 / 24 | 156 |
| GE-med 20ms bursts | RS k<=64 10% | 2.13 | 1.99 | 0.11 | 0 | 0.00 | 0.00 | 10.8 | 12.7 | 17 / 52 | 151 |
| GE-med 20ms bursts | RS k<=64 20% | 2.13 | 1.90 | 0.10 | 0 | 0.00 | 0.00 | 23.3 | 24.9 | 20 / 59 | 153 |
| GE-long 60ms bursts | none (NACK only) | 2.57 | 2.57 | 0.33 | 0 | 0.00 | 0.00 | 0.0 | 2.9 | 0 / 0 | 187 |
| GE-long 60ms bursts | XOR row k=10 (10%) | 2.57 | 2.47 | 0.33 | 0 | 0.00 | 0.00 | 10.7 | 13.4 | 7 / 12 | 186 |
| GE-long 60ms bursts | XOR row k=5 (20%) | 2.56 | 2.45 | 0.35 | 0 | 0.00 | 0.00 | 23.3 | 25.9 | 4 / 6 | 186 |
| GE-long 60ms bursts | XOR col 10x10 (10%) | 2.58 | 2.29 | 0.19 | 0.001 | 0.05 | 0.00 | 10.2 | 12.7 | 93 / 161 | 235 |
| GE-long 60ms bursts | XOR 2D 10x10 (20%) | 2.60 | 2.27 | 0.20 | 0.0008 | 0.10 | 0.00 | 20.0 | 22.4 | 78 / 184 | 237 |
| GE-long 60ms bursts | RS k<=20 10% | 2.56 | 2.45 | 0.32 | 0 | 0.00 | 0.00 | 10.8 | 13.4 | 13 / 23 | 189 |
| GE-long 60ms bursts | RS k<=20 20% | 2.58 | 2.44 | 0.33 | 0 | 0.00 | 0.00 | 23.5 | 26.0 | 13 / 23 | 192 |
| GE-long 60ms bursts | RS k<=64 10% | 2.56 | 2.44 | 0.33 | 0 | 0.00 | 0.00 | 10.8 | 13.4 | 16 / 41 | 190 |
| GE-long 60ms bursts | RS k<=64 20% | 2.57 | 2.42 | 0.32 | 0 | 0.00 | 0.00 | 23.3 | 25.7 | 19 / 64 | 189 |
| GE-heavy 30ms/300ms | none (NACK only) | 6.92 | 6.92 | 0.98 | 0.0002 | 0.00 | 0.00 | 0.0 | 8.0 | 0 / 0 | 161 |
| GE-heavy 30ms/300ms | XOR row k=10 (10%) | 6.95 | 6.49 | 0.99 | 0.001 | 0.10 | 0.00 | 10.7 | 17.6 | 7 / 13 | 156 |
| GE-heavy 30ms/300ms | XOR row k=5 (20%) | 6.97 | 6.39 | 0.95 | 0.0003 | 0.00 | 0.00 | 23.3 | 29.7 | 4 / 6 | 158 |
| GE-heavy 30ms/300ms | XOR col 10x10 (10%) | 6.98 | 5.58 | 0.59 | 0.007 | 0.30 | 0.01 | 10.2 | 16.2 | 87 / 160 | 213 |
| GE-heavy 30ms/300ms | XOR 2D 10x10 (20%) | 6.94 | 5.13 | 0.60 | 0.002 | 0.10 | 0.00 | 20.0 | 25.4 | 74 / 180 | 213 |
| GE-heavy 30ms/300ms | RS k<=20 10% | 6.96 | 6.44 | 1.04 | 0.0003 | 0.00 | 0.00 | 10.8 | 17.4 | 13 / 23 | 160 |
| GE-heavy 30ms/300ms | RS k<=20 20% | 6.94 | 6.12 | 1.01 | 0.001 | 0.05 | 0.00 | 23.5 | 29.1 | 14 / 24 | 161 |
| GE-heavy 30ms/300ms | RS k<=64 10% | 6.96 | 6.42 | 1.02 | 0.001 | 0.05 | 0.00 | 10.8 | 17.2 | 16 / 49 | 159 |
| GE-heavy 30ms/300ms | RS k<=64 20% | 6.97 | 6.12 | 1.04 | 0.002 | 0.10 | 0.00 | 23.3 | 28.6 | 18 / 57 | 158 |
| Drop200 /10s | none (NACK only) | 2.23 | 2.23 | 0.010 | 0 | 0.00 | 0.00 | 0.0 | 2.3 | 0 / 0 | 276 |
| Drop200 /10s | XOR row k=10 (10%) | 2.23 | 2.05 | 0.008 | 0 | 0.00 | 0.00 | 10.7 | 12.8 | 6 / 12 | 284 |
| Drop200 /10s | XOR row k=5 (20%) | 2.23 | 2.04 | 0.007 | 0 | 0.00 | 0.00 | 23.3 | 25.3 | 3 / 6 | 279 |
| Drop200 /10s | XOR col 10x10 (10%) | 2.24 | 2.04 | 0.004 | 0 | 0.00 | 0.00 | 10.2 | 12.3 | 88 / 161 | 300 |
| Drop200 /10s | XOR 2D 10x10 (20%) | 2.23 | 2.03 | 0.006 | 0 | 0.00 | 0.00 | 20.0 | 22.0 | 21 / 127 | 296 |
| Drop200 /10s | RS k<=20 10% | 2.23 | 2.04 | 0.009 | 0 | 0.00 | 0.00 | 10.8 | 12.8 | 12 / 23 | 284 |
| Drop200 /10s | RS k<=20 20% | 2.23 | 2.04 | 0.008 | 0 | 0.00 | 0.00 | 23.5 | 25.6 | 11 / 22 | 282 |
| Drop200 /10s | RS k<=64 10% | 2.23 | 2.04 | 0.008 | 0 | 0.00 | 0.00 | 10.8 | 12.8 | 14 / 36 | 284 |
| Drop200 /10s | RS k<=64 20% | 2.23 | 2.04 | 0.008 | 0 | 0.00 | 0.00 | 23.3 | 25.3 | 14 / 37 | 281 |
| Drop500 /10s | none (NACK only) | 5.25 | 5.25 | 0.021 | 0.0006 | 0.20 | 0.17 | 0.0 | 5.3 | 0 / 0 | 559 |
| Drop500 /10s | XOR row k=10 (10%) | 5.25 | 5.07 | 0.021 | 0.0005 | 0.20 | 0.26 | 10.7 | 16.0 | 6 / 12 | 555 |
| Drop500 /10s | XOR row k=5 (20%) | 5.25 | 5.07 | 0.020 | 0 | 0.00 | 0.00 | 23.3 | 28.5 | 3 / 6 | 541 |
| Drop500 /10s | XOR col 10x10 (10%) | 5.25 | 5.06 | 0.015 | 0 | 0.00 | 0.00 | 10.2 | 15.4 | 87 / 160 | 563 |
| Drop500 /10s | XOR 2D 10x10 (20%) | 5.25 | 5.05 | 0.016 | 0 | 0.00 | 0.00 | 20.0 | 25.1 | 22 / 152 | 542 |
| Drop500 /10s | RS k<=20 10% | 5.25 | 5.06 | 0.022 | 0 | 0.00 | 0.00 | 10.8 | 16.0 | 12 / 23 | 555 |
| Drop500 /10s | RS k<=20 20% | 5.25 | 5.06 | 0.019 | 0 | 0.00 | 0.00 | 23.5 | 28.7 | 12 / 22 | 544 |
| Drop500 /10s | RS k<=64 10% | 5.25 | 5.06 | 0.021 | 0 | 0.00 | 0.00 | 10.8 | 16.0 | 15 / 40 | 555 |
| Drop500 /10s | RS k<=64 20% | 5.25 | 5.06 | 0.019 | 0 | 0.00 | 0.00 | 23.3 | 28.4 | 14 / 41 | 543 |
| Drop1000 /10s | none (NACK only) | 10.24 | 10.24 | 0.045 | 0.040 | 14.50 | 7.55 | 0.0 | 10.3 | 0 / 0 | 1011 |
| Drop1000 /10s | XOR row k=10 (10%) | 10.24 | 10.07 | 0.042 | 0.023 | 8.35 | 5.89 | 10.7 | 21.1 | 6 / 12 | 987 |
| Drop1000 /10s | XOR row k=5 (20%) | 10.24 | 10.08 | 0.044 | 0.019 | 6.55 | 4.64 | 23.3 | 33.5 | 3 / 6 | 957 |
| Drop1000 /10s | XOR col 10x10 (10%) | 10.25 | 10.07 | 0.037 | 0.023 | 8.40 | 5.83 | 10.2 | 20.5 | 86 / 160 | 996 |
| Drop1000 /10s | XOR 2D 10x10 (20%) | 10.24 | 10.06 | 0.037 | 0.025 | 7.60 | 5.51 | 20.0 | 30.2 | 17 / 81 | 956 |
| Drop1000 /10s | RS k<=20 10% | 10.24 | 10.07 | 0.043 | 0.021 | 7.60 | 5.50 | 10.8 | 21.2 | 12 / 22 | 987 |
| Drop1000 /10s | RS k<=20 20% | 10.25 | 10.07 | 0.045 | 0.017 | 5.70 | 4.55 | 23.5 | 33.9 | 12 / 21 | 959 |
| Drop1000 /10s | RS k<=64 10% | 10.25 | 10.07 | 0.043 | 0.021 | 7.25 | 5.85 | 10.8 | 21.2 | 14 / 32 | 987 |
| Drop1000 /10s | RS k<=64 20% | 10.25 | 10.07 | 0.045 | 0.019 | 6.10 | 4.96 | 23.3 | 33.5 | 14 / 31 | 959 |

## E2: RTT x latency budget (single link, 6 Mbit/s, full NACK, 10 seeds)

| Case | Policy | Lost before repair % | Residual % | Video frames lost /min | Freeze s/min | Audio frames lost /min | Parity % | Total overhead % | Max queue ms |
|---|---|---|---|---|---|---|---|---|---|
| U5 uniform 5% / RTT 60 / budget 0.8 s | none (NACK only) | 5.03 | 0.0002 | 0.05 | 0.01 (worst 0.08) | 0.05 | 0.0 | 5.8 | 146 |
| U5 uniform 5% / RTT 60 / budget 0.8 s | RS k<=20 20% | 5.05 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.5 | 23.7 | 147 |
| U5 uniform 5% / RTT 60 / budget 0.8 s | RS k<=64 20% | 5.05 | 0.0001 | 0.00 | 0.00 (worst 0.00) | 0.05 | 23.3 | 23.5 | 143 |
| U5 uniform 5% / RTT 60 / budget 0.8 s | adaptive RS | 5.02 | 0.0001 | 0.00 | 0.00 (worst 0.00) | 0.05 | 0.0 | 5.8 | 145 |
| U5 uniform 5% / RTT 60 / budget 2.0 s | none (NACK only) | 5.03 | 0.0002 | 0.00 | 0.00 (worst 0.00) | 0.10 | 0.0 | 5.8 | 146 |
| U5 uniform 5% / RTT 60 / budget 2.0 s | RS k<=20 20% | 5.05 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.5 | 23.7 | 147 |
| U5 uniform 5% / RTT 60 / budget 2.0 s | RS k<=64 20% | 5.05 | 0.0001 | 0.00 | 0.00 (worst 0.00) | 0.05 | 23.3 | 23.5 | 143 |
| U5 uniform 5% / RTT 60 / budget 2.0 s | adaptive RS | 5.02 | 0.0001 | 0.00 | 0.00 (worst 0.00) | 0.05 | 0.0 | 5.8 | 145 |
| U5 uniform 5% / RTT 60 / budget 4.0 s | none (NACK only) | 5.03 | 0.0002 | 0.00 | 0.00 (worst 0.00) | 0.10 | 0.0 | 5.8 | 146 |
| U5 uniform 5% / RTT 60 / budget 4.0 s | RS k<=20 20% | 5.05 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.5 | 23.7 | 147 |
| U5 uniform 5% / RTT 60 / budget 4.0 s | RS k<=64 20% | 5.05 | 0.0001 | 0.00 | 0.00 (worst 0.00) | 0.05 | 23.3 | 23.5 | 143 |
| U5 uniform 5% / RTT 60 / budget 4.0 s | adaptive RS | 5.02 | 0.0001 | 0.00 | 0.00 (worst 0.00) | 0.05 | 0.0 | 5.8 | 145 |
| U5 uniform 5% / RTT 150 / budget 0.8 s | none (NACK only) | 5.04 | 0.012 | 4.50 | 2.56 (worst 4.63) | 0.40 | 0.0 | 5.8 | 146 |
| U5 uniform 5% / RTT 150 / budget 0.8 s | RS k<=20 20% | 5.05 | 0.002 | 0.05 | 0.05 (worst 0.50) | 0.50 | 23.5 | 23.7 | 147 |
| U5 uniform 5% / RTT 150 / budget 0.8 s | RS k<=64 20% | 5.04 | 0.0008 | 0.00 | 0.00 (worst 0.00) | 0.30 | 23.3 | 23.4 | 143 |
| U5 uniform 5% / RTT 150 / budget 0.8 s | adaptive RS | 5.04 | 0.0001 | 0.00 | 0.00 (worst 0.00) | 0.05 | 23.4 | 26.4 | 142 |
| U5 uniform 5% / RTT 150 / budget 2.0 s | none (NACK only) | 5.04 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 5.8 | 145 |
| U5 uniform 5% / RTT 150 / budget 2.0 s | RS k<=20 20% | 5.06 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.5 | 23.7 | 147 |
| U5 uniform 5% / RTT 150 / budget 2.0 s | RS k<=64 20% | 5.03 | 0.0004 | 0.00 | 0.00 (worst 0.00) | 0.15 | 23.3 | 23.4 | 143 |
| U5 uniform 5% / RTT 150 / budget 2.0 s | adaptive RS | 5.02 | 0.0001 | 0.00 | 0.00 (worst 0.00) | 0.05 | 0.0 | 5.8 | 145 |
| U5 uniform 5% / RTT 150 / budget 4.0 s | none (NACK only) | 5.04 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 5.8 | 145 |
| U5 uniform 5% / RTT 150 / budget 4.0 s | RS k<=20 20% | 5.06 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.5 | 23.7 | 147 |
| U5 uniform 5% / RTT 150 / budget 4.0 s | RS k<=64 20% | 5.03 | 0.0004 | 0.00 | 0.00 (worst 0.00) | 0.15 | 23.3 | 23.4 | 143 |
| U5 uniform 5% / RTT 150 / budget 4.0 s | adaptive RS | 5.02 | 0.0001 | 0.00 | 0.00 (worst 0.00) | 0.05 | 0.0 | 5.8 | 145 |
| U5 uniform 5% / RTT 300 / budget 0.8 s | none (NACK only) | 5.04 | 0.20 | 74.10 | 32.96 (worst 37.67) | 6.45 | 0.0 | 5.5 | 145 |
| U5 uniform 5% / RTT 300 / budget 0.8 s | RS k<=20 20% | 5.05 | 0.025 | 0.55 | 0.51 (worst 1.15) | 6.65 | 23.5 | 23.7 | 147 |
| U5 uniform 5% / RTT 300 / budget 0.8 s | RS k<=64 20% | 5.02 | 0.026 | 0.35 | 0.24 (worst 0.82) | 8.00 | 23.3 | 23.4 | 143 |
| U5 uniform 5% / RTT 300 / budget 0.8 s | adaptive RS | 5.04 | 0.012 | 1.45 | 1.16 (worst 1.70) | 0.70 | 23.2 | 26.2 | 141 |
| U5 uniform 5% / RTT 300 / budget 2.0 s | none (NACK only) | 5.03 | 0.0001 | 0.05 | 0.03 (worst 0.33) | 0.00 | 0.0 | 6.1 | 145 |
| U5 uniform 5% / RTT 300 / budget 2.0 s | RS k<=20 20% | 5.05 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.5 | 23.7 | 147 |
| U5 uniform 5% / RTT 300 / budget 2.0 s | RS k<=64 20% | 5.03 | 0.0001 | 0.00 | 0.00 (worst 0.00) | 0.05 | 23.3 | 23.4 | 143 |
| U5 uniform 5% / RTT 300 / budget 2.0 s | adaptive RS | 5.03 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.3 | 26.2 | 141 |
| U5 uniform 5% / RTT 300 / budget 4.0 s | none (NACK only) | 5.03 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 6.1 | 145 |
| U5 uniform 5% / RTT 300 / budget 4.0 s | RS k<=20 20% | 5.05 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.5 | 23.7 | 147 |
| U5 uniform 5% / RTT 300 / budget 4.0 s | RS k<=64 20% | 5.03 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.3 | 23.4 | 143 |
| U5 uniform 5% / RTT 300 / budget 4.0 s | adaptive RS | 5.03 | 0.0002 | 0.00 | 0.00 (worst 0.00) | 0.10 | 0.0 | 6.1 | 145 |
| U5 uniform 5% / RTT 600 / budget 0.8 s | none (NACK only) | 5.04 | 1.70 | 447.20 | 53.21 (worst 54.56) | 48.00 | 0.0 | 4.2 | 145 |
| U5 uniform 5% / RTT 600 / budget 0.8 s | RS k<=20 20% | 5.04 | 0.15 | 2.20 | 1.78 (worst 3.84) | 46.35 | 23.5 | 23.7 | 147 |
| U5 uniform 5% / RTT 600 / budget 0.8 s | RS k<=64 20% | 5.03 | 0.16 | 2.30 | 1.97 (worst 2.72) | 46.60 | 23.3 | 23.4 | 143 |
| U5 uniform 5% / RTT 600 / budget 0.8 s | adaptive RS | 5.04 | 0.049 | 5.40 | 2.59 (worst 4.83) | 2.65 | 23.2 | 26.1 | 141 |
| U5 uniform 5% / RTT 600 / budget 2.0 s | none (NACK only) | 5.04 | 0.11 | 41.35 | 27.95 (worst 31.60) | 3.50 | 0.0 | 6.3 | 146 |
| U5 uniform 5% / RTT 600 / budget 2.0 s | RS k<=20 20% | 5.04 | 0.011 | 0.20 | 0.20 (worst 1.20) | 3.15 | 23.5 | 23.7 | 147 |
| U5 uniform 5% / RTT 600 / budget 2.0 s | RS k<=64 20% | 5.05 | 0.013 | 0.35 | 0.40 (worst 1.22) | 3.00 | 23.3 | 23.5 | 143 |
| U5 uniform 5% / RTT 600 / budget 2.0 s | adaptive RS | 5.04 | 0.002 | 0.20 | 0.25 (worst 0.95) | 0.15 | 23.1 | 26.1 | 141 |
| U5 uniform 5% / RTT 600 / budget 4.0 s | none (NACK only) | 5.03 | 0.0001 | 0.00 | 0.00 (worst 0.00) | 0.05 | 0.0 | 6.5 | 146 |
| U5 uniform 5% / RTT 600 / budget 4.0 s | RS k<=20 20% | 5.04 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.5 | 23.7 | 147 |
| U5 uniform 5% / RTT 600 / budget 4.0 s | RS k<=64 20% | 5.04 | 0.0004 | 0.00 | 0.00 (worst 0.00) | 0.15 | 23.3 | 23.5 | 143 |
| U5 uniform 5% / RTT 600 / budget 4.0 s | adaptive RS | 5.06 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.2 | 26.1 | 141 |
| GE-med 20ms bursts / RTT 60 / budget 0.8 s | none (NACK only) | 2.12 | 0.0005 | 0.05 | 0.05 (worst 0.46) | 0.00 | 0.0 | 2.3 | 183 |
| GE-med 20ms bursts / RTT 60 / budget 0.8 s | RS k<=20 20% | 2.13 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.5 | 25.3 | 177 |
| GE-med 20ms bursts / RTT 60 / budget 0.8 s | RS k<=64 20% | 2.14 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.3 | 24.9 | 172 |
| GE-med 20ms bursts / RTT 60 / budget 0.8 s | adaptive RS | 2.12 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 2.3 | 184 |
| GE-med 20ms bursts / RTT 60 / budget 2.0 s | none (NACK only) | 2.12 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 2.3 | 184 |
| GE-med 20ms bursts / RTT 60 / budget 2.0 s | RS k<=20 20% | 2.13 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.5 | 25.3 | 177 |
| GE-med 20ms bursts / RTT 60 / budget 2.0 s | RS k<=64 20% | 2.13 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.3 | 24.9 | 172 |
| GE-med 20ms bursts / RTT 60 / budget 2.0 s | adaptive RS | 2.12 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 2.3 | 184 |
| GE-med 20ms bursts / RTT 60 / budget 4.0 s | none (NACK only) | 2.12 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 2.3 | 184 |
| GE-med 20ms bursts / RTT 60 / budget 4.0 s | RS k<=20 20% | 2.13 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.5 | 25.3 | 177 |
| GE-med 20ms bursts / RTT 60 / budget 4.0 s | RS k<=64 20% | 2.13 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.3 | 25.0 | 172 |
| GE-med 20ms bursts / RTT 60 / budget 4.0 s | adaptive RS | 2.12 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 2.3 | 184 |
| GE-med 20ms bursts / RTT 150 / budget 0.8 s | none (NACK only) | 2.14 | 0.003 | 0.20 | 0.13 (worst 0.50) | 0.05 | 0.0 | 2.4 | 183 |
| GE-med 20ms bursts / RTT 150 / budget 0.8 s | RS k<=20 20% | 2.14 | 0.002 | 0.10 | 0.07 (worst 0.50) | 0.05 | 23.5 | 25.3 | 177 |
| GE-med 20ms bursts / RTT 150 / budget 0.8 s | RS k<=64 20% | 2.15 | 0.0010 | 0.05 | 0.01 (worst 0.15) | 0.05 | 23.3 | 25.0 | 173 |
| GE-med 20ms bursts / RTT 150 / budget 0.8 s | adaptive RS | 2.14 | 0.003 | 0.20 | 0.14 (worst 0.65) | 0.00 | 12.3 | 16.7 | 174 |
| GE-med 20ms bursts / RTT 150 / budget 2.0 s | none (NACK only) | 2.14 | 0.0001 | 0.00 | 0.00 (worst 0.00) | 0.05 | 0.0 | 2.4 | 182 |
| GE-med 20ms bursts / RTT 150 / budget 2.0 s | RS k<=20 20% | 2.13 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.5 | 25.3 | 177 |
| GE-med 20ms bursts / RTT 150 / budget 2.0 s | RS k<=64 20% | 2.14 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.3 | 25.0 | 173 |
| GE-med 20ms bursts / RTT 150 / budget 2.0 s | adaptive RS | 2.14 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 2.4 | 183 |
| GE-med 20ms bursts / RTT 150 / budget 4.0 s | none (NACK only) | 2.14 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 2.4 | 183 |
| GE-med 20ms bursts / RTT 150 / budget 4.0 s | RS k<=20 20% | 2.14 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.5 | 25.3 | 177 |
| GE-med 20ms bursts / RTT 150 / budget 4.0 s | RS k<=64 20% | 2.14 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.3 | 25.0 | 173 |
| GE-med 20ms bursts / RTT 150 / budget 4.0 s | adaptive RS | 2.13 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 2.4 | 183 |
| GE-med 20ms bursts / RTT 300 / budget 0.8 s | none (NACK only) | 2.13 | 0.073 | 5.05 | 3.27 (worst 6.32) | 1.80 | 0.0 | 2.4 | 181 |
| GE-med 20ms bursts / RTT 300 / budget 0.8 s | RS k<=20 20% | 2.13 | 0.068 | 2.65 | 1.58 (worst 3.94) | 1.70 | 23.5 | 25.3 | 177 |
| GE-med 20ms bursts / RTT 300 / budget 0.8 s | RS k<=64 20% | 2.13 | 0.071 | 2.65 | 1.44 (worst 2.74) | 1.65 | 23.3 | 24.9 | 173 |
| GE-med 20ms bursts / RTT 300 / budget 0.8 s | adaptive RS | 2.13 | 0.072 | 3.60 | 2.14 (worst 4.02) | 0.80 | 12.2 | 16.6 | 173 |
| GE-med 20ms bursts / RTT 300 / budget 2.0 s | none (NACK only) | 2.13 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 2.5 | 181 |
| GE-med 20ms bursts / RTT 300 / budget 2.0 s | RS k<=20 20% | 2.12 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.5 | 25.4 | 178 |
| GE-med 20ms bursts / RTT 300 / budget 2.0 s | RS k<=64 20% | 2.12 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.3 | 25.1 | 174 |
| GE-med 20ms bursts / RTT 300 / budget 2.0 s | adaptive RS | 2.12 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 12.2 | 16.7 | 173 |
| GE-med 20ms bursts / RTT 300 / budget 4.0 s | none (NACK only) | 2.13 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 2.5 | 182 |
| GE-med 20ms bursts / RTT 300 / budget 4.0 s | RS k<=20 20% | 2.12 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.5 | 25.4 | 178 |
| GE-med 20ms bursts / RTT 300 / budget 4.0 s | RS k<=64 20% | 2.12 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.3 | 25.1 | 174 |
| GE-med 20ms bursts / RTT 300 / budget 4.0 s | adaptive RS | 2.13 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 2.5 | 182 |
| GE-med 20ms bursts / RTT 600 / budget 0.8 s | none (NACK only) | 2.13 | 0.99 | 50.50 | 24.44 (worst 27.04) | 25.75 | 0.0 | 1.7 | 174 |
| GE-med 20ms bursts / RTT 600 / budget 0.8 s | RS k<=20 20% | 2.13 | 0.98 | 31.25 | 17.10 (worst 20.98) | 28.80 | 23.5 | 24.7 | 170 |
| GE-med 20ms bursts / RTT 600 / budget 0.8 s | RS k<=64 20% | 2.13 | 0.95 | 30.00 | 16.61 (worst 18.84) | 28.80 | 23.3 | 24.4 | 167 |
| GE-med 20ms bursts / RTT 600 / budget 0.8 s | adaptive RS | 2.13 | 0.90 | 33.05 | 17.64 (worst 21.11) | 10.75 | 12.2 | 16.0 | 169 |
| GE-med 20ms bursts / RTT 600 / budget 2.0 s | none (NACK only) | 2.13 | 0.012 | 0.90 | 0.99 (worst 2.40) | 0.45 | 0.0 | 2.6 | 187 |
| GE-med 20ms bursts / RTT 600 / budget 2.0 s | RS k<=20 20% | 2.14 | 0.011 | 0.70 | 0.81 (worst 1.82) | 0.35 | 23.5 | 25.5 | 181 |
| GE-med 20ms bursts / RTT 600 / budget 2.0 s | RS k<=64 20% | 2.14 | 0.010 | 0.45 | 0.47 (worst 1.38) | 0.50 | 23.3 | 25.2 | 177 |
| GE-med 20ms bursts / RTT 600 / budget 2.0 s | adaptive RS | 2.14 | 0.008 | 0.65 | 0.60 (worst 2.35) | 0.00 | 12.1 | 16.8 | 179 |
| GE-med 20ms bursts / RTT 600 / budget 4.0 s | none (NACK only) | 2.13 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 2.6 | 184 |
| GE-med 20ms bursts / RTT 600 / budget 4.0 s | RS k<=20 20% | 2.14 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.5 | 25.5 | 179 |
| GE-med 20ms bursts / RTT 600 / budget 4.0 s | RS k<=64 20% | 2.14 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.3 | 25.2 | 175 |
| GE-med 20ms bursts / RTT 600 / budget 4.0 s | adaptive RS | 2.14 | 0.0001 | 0.05 | 0.06 (worst 0.57) | 0.00 | 12.1 | 16.8 | 176 |
| GE-heavy 30ms/300ms / RTT 60 / budget 0.8 s | none (NACK only) | 6.91 | 0.007 | 1.45 | 0.83 (worst 1.58) | 0.25 | 0.0 | 7.9 | 218 |
| GE-heavy 30ms/300ms / RTT 60 / budget 0.8 s | RS k<=20 20% | 6.94 | 0.004 | 0.35 | 0.21 (worst 1.11) | 0.25 | 23.5 | 29.1 | 193 |
| GE-heavy 30ms/300ms / RTT 60 / budget 0.8 s | RS k<=64 20% | 6.95 | 0.007 | 0.75 | 0.43 (worst 1.56) | 0.20 | 23.3 | 28.7 | 187 |
| GE-heavy 30ms/300ms / RTT 60 / budget 0.8 s | adaptive RS | 6.89 | 0.008 | 1.55 | 0.69 (worst 1.73) | 0.35 | 0.0 | 7.9 | 219 |
| GE-heavy 30ms/300ms / RTT 60 / budget 2.0 s | none (NACK only) | 6.93 | 0.0002 | 0.00 | 0.00 (worst 0.00) | 0.10 | 0.0 | 8.0 | 218 |
| GE-heavy 30ms/300ms / RTT 60 / budget 2.0 s | RS k<=20 20% | 6.92 | 0.001 | 0.05 | 0.00 (worst 0.02) | 0.15 | 23.5 | 29.1 | 195 |
| GE-heavy 30ms/300ms / RTT 60 / budget 2.0 s | RS k<=64 20% | 6.92 | 0.002 | 0.10 | 0.00 (worst 0.02) | 0.20 | 23.3 | 28.6 | 190 |
| GE-heavy 30ms/300ms / RTT 60 / budget 2.0 s | adaptive RS | 6.90 | 0.0005 | 0.05 | 0.00 (worst 0.02) | 0.10 | 0.0 | 8.0 | 217 |
| GE-heavy 30ms/300ms / RTT 60 / budget 4.0 s | none (NACK only) | 6.92 | 0.0008 | 0.05 | 0.00 (worst 0.02) | 0.10 | 0.0 | 7.9 | 216 |
| GE-heavy 30ms/300ms / RTT 60 / budget 4.0 s | RS k<=20 20% | 6.92 | 0.0001 | 0.00 | 0.00 (worst 0.00) | 0.05 | 23.5 | 29.1 | 198 |
| GE-heavy 30ms/300ms / RTT 60 / budget 4.0 s | RS k<=64 20% | 6.92 | 0.0004 | 0.00 | 0.00 (worst 0.00) | 0.15 | 23.3 | 28.6 | 192 |
| GE-heavy 30ms/300ms / RTT 60 / budget 4.0 s | adaptive RS | 6.91 | 0.0006 | 0.05 | 0.00 (worst 0.02) | 0.20 | 0.0 | 7.9 | 218 |
| GE-heavy 30ms/300ms / RTT 150 / budget 0.8 s | none (NACK only) | 6.91 | 0.10 | 15.05 | 6.72 (worst 8.52) | 2.95 | 0.0 | 7.9 | 207 |
| GE-heavy 30ms/300ms / RTT 150 / budget 0.8 s | RS k<=20 20% | 6.91 | 0.099 | 7.80 | 3.83 (worst 4.63) | 2.70 | 23.5 | 29.0 | 186 |
| GE-heavy 30ms/300ms / RTT 150 / budget 0.8 s | RS k<=64 20% | 6.90 | 0.091 | 6.85 | 3.61 (worst 6.12) | 2.10 | 23.3 | 28.5 | 179 |
| GE-heavy 30ms/300ms / RTT 150 / budget 0.8 s | adaptive RS | 6.94 | 0.081 | 6.05 | 2.99 (worst 5.33) | 0.80 | 29.7 | 37.6 | 175 |
| GE-heavy 30ms/300ms / RTT 150 / budget 2.0 s | none (NACK only) | 6.93 | 0.0005 | 0.05 | 0.00 (worst 0.02) | 0.10 | 0.0 | 8.0 | 209 |
| GE-heavy 30ms/300ms / RTT 150 / budget 2.0 s | RS k<=20 20% | 6.94 | 0.001 | 0.10 | 0.01 (worst 0.10) | 0.10 | 23.5 | 29.0 | 180 |
| GE-heavy 30ms/300ms / RTT 150 / budget 2.0 s | RS k<=64 20% | 6.94 | 0.002 | 0.05 | 0.00 (worst 0.02) | 0.20 | 23.3 | 28.6 | 176 |
| GE-heavy 30ms/300ms / RTT 150 / budget 2.0 s | adaptive RS | 6.90 | 0.0005 | 0.00 | 0.00 (worst 0.00) | 0.20 | 0.0 | 7.9 | 206 |
| GE-heavy 30ms/300ms / RTT 150 / budget 4.0 s | none (NACK only) | 6.94 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 8.0 | 210 |
| GE-heavy 30ms/300ms / RTT 150 / budget 4.0 s | RS k<=20 20% | 6.95 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.5 | 29.1 | 183 |
| GE-heavy 30ms/300ms / RTT 150 / budget 4.0 s | RS k<=64 20% | 6.96 | 0.0007 | 0.05 | 0.00 (worst 0.02) | 0.15 | 23.3 | 28.7 | 178 |
| GE-heavy 30ms/300ms / RTT 150 / budget 4.0 s | adaptive RS | 6.91 | 0.0001 | 0.00 | 0.00 (worst 0.00) | 0.05 | 0.0 | 8.0 | 210 |
| GE-heavy 30ms/300ms / RTT 300 / budget 0.8 s | none (NACK only) | 6.94 | 0.65 | 79.00 | 27.32 (worst 29.22) | 17.45 | 0.0 | 7.4 | 189 |
| GE-heavy 30ms/300ms / RTT 300 / budget 0.8 s | RS k<=20 20% | 6.95 | 0.63 | 39.75 | 18.32 (worst 20.87) | 16.95 | 23.5 | 28.6 | 180 |
| GE-heavy 30ms/300ms / RTT 300 / budget 0.8 s | RS k<=64 20% | 6.95 | 0.64 | 39.60 | 17.18 (worst 18.87) | 16.80 | 23.3 | 28.2 | 175 |
| GE-heavy 30ms/300ms / RTT 300 / budget 0.8 s | adaptive RS | 6.96 | 0.58 | 35.15 | 16.52 (worst 19.39) | 4.05 | 29.7 | 37.3 | 169 |
| GE-heavy 30ms/300ms / RTT 300 / budget 2.0 s | none (NACK only) | 6.95 | 0.005 | 1.15 | 0.97 (worst 2.90) | 0.15 | 0.0 | 8.4 | 207 |
| GE-heavy 30ms/300ms / RTT 300 / budget 2.0 s | RS k<=20 20% | 6.95 | 0.005 | 0.45 | 0.44 (worst 1.72) | 0.15 | 23.5 | 29.3 | 179 |
| GE-heavy 30ms/300ms / RTT 300 / budget 2.0 s | RS k<=64 20% | 6.94 | 0.006 | 0.60 | 0.39 (worst 1.33) | 0.30 | 23.3 | 28.9 | 174 |
| GE-heavy 30ms/300ms / RTT 300 / budget 2.0 s | adaptive RS | 6.97 | 0.005 | 0.40 | 0.47 (worst 2.02) | 0.05 | 29.8 | 38.0 | 170 |
| GE-heavy 30ms/300ms / RTT 300 / budget 4.0 s | none (NACK only) | 6.93 | 0.0004 | 0.00 | 0.00 (worst 0.00) | 0.15 | 0.0 | 8.4 | 205 |
| GE-heavy 30ms/300ms / RTT 300 / budget 4.0 s | RS k<=20 20% | 6.95 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.5 | 29.3 | 178 |
| GE-heavy 30ms/300ms / RTT 300 / budget 4.0 s | RS k<=64 20% | 6.93 | 0.0004 | 0.00 | 0.00 (worst 0.00) | 0.15 | 23.3 | 28.9 | 175 |
| GE-heavy 30ms/300ms / RTT 300 / budget 4.0 s | adaptive RS | 6.92 | 0.0002 | 0.00 | 0.00 (worst 0.00) | 0.10 | 0.0 | 8.3 | 206 |
| GE-heavy 30ms/300ms / RTT 600 / budget 0.8 s | none (NACK only) | 6.95 | 3.44 | 241.90 | 47.63 (worst 48.97) | 91.10 | 0.0 | 5.5 | 192 |
| GE-heavy 30ms/300ms / RTT 600 / budget 0.8 s | RS k<=20 20% | 6.97 | 3.12 | 128.15 | 38.58 (worst 41.29) | 92.40 | 23.5 | 27.3 | 176 |
| GE-heavy 30ms/300ms / RTT 600 / budget 0.8 s | RS k<=64 20% | 6.94 | 2.95 | 121.35 | 37.22 (worst 40.62) | 89.05 | 23.3 | 27.0 | 174 |
| GE-heavy 30ms/300ms / RTT 600 / budget 0.8 s | adaptive RS | 6.98 | 2.56 | 108.60 | 35.52 (worst 38.17) | 24.70 | 29.5 | 36.0 | 169 |
| GE-heavy 30ms/300ms / RTT 600 / budget 2.0 s | none (NACK only) | 6.94 | 0.23 | 34.60 | 21.47 (worst 24.37) | 7.40 | 0.0 | 8.5 | 205 |
| GE-heavy 30ms/300ms / RTT 600 / budget 2.0 s | RS k<=20 20% | 6.94 | 0.27 | 19.50 | 14.85 (worst 19.42) | 6.80 | 23.5 | 29.5 | 189 |
| GE-heavy 30ms/300ms / RTT 600 / budget 2.0 s | RS k<=64 20% | 6.93 | 0.27 | 19.30 | 13.98 (worst 16.93) | 5.85 | 23.3 | 29.0 | 183 |
| GE-heavy 30ms/300ms / RTT 600 / budget 2.0 s | adaptive RS | 6.97 | 0.26 | 17.35 | 12.62 (worst 17.39) | 2.30 | 29.5 | 37.9 | 174 |
| GE-heavy 30ms/300ms / RTT 600 / budget 4.0 s | none (NACK only) | 6.94 | 0.003 | 0.75 | 0.73 (worst 2.00) | 0.25 | 0.0 | 8.9 | 203 |
| GE-heavy 30ms/300ms / RTT 600 / budget 4.0 s | RS k<=20 20% | 6.95 | 0.001 | 0.05 | 0.01 (worst 0.15) | 0.20 | 23.5 | 29.7 | 183 |
| GE-heavy 30ms/300ms / RTT 600 / budget 4.0 s | RS k<=64 20% | 6.94 | 0.004 | 0.35 | 0.27 (worst 1.02) | 0.15 | 23.3 | 29.3 | 179 |
| GE-heavy 30ms/300ms / RTT 600 / budget 4.0 s | adaptive RS | 6.95 | 0.001 | 0.10 | 0.12 (worst 0.67) | 0.00 | 29.6 | 38.2 | 174 |
| Drop500 /10s / RTT 60 / budget 0.8 s | none (NACK only) | 5.25 | 0.027 | 10.45 | 4.86 (worst 6.44) | 0.40 | 0.0 | 5.3 | 502 |
| Drop500 /10s / RTT 60 / budget 0.8 s | RS k<=20 20% | 5.25 | 0.021 | 6.45 | 2.98 (worst 4.30) | 0.50 | 23.5 | 28.7 | 448 |
| Drop500 /10s / RTT 60 / budget 0.8 s | RS k<=64 20% | 5.25 | 0.023 | 6.35 | 2.96 (worst 4.12) | 0.65 | 23.3 | 28.4 | 443 |
| Drop500 /10s / RTT 60 / budget 0.8 s | adaptive RS | 5.25 | 0.028 | 10.85 | 4.32 (worst 5.99) | 0.90 | 0.0 | 5.3 | 504 |
| Drop500 /10s / RTT 60 / budget 2.0 s | none (NACK only) | 5.25 | 0.0006 | 0.20 | 0.17 (worst 0.88) | 0.00 | 0.0 | 5.3 | 502 |
| Drop500 /10s / RTT 60 / budget 2.0 s | RS k<=20 20% | 5.25 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.5 | 28.7 | 445 |
| Drop500 /10s / RTT 60 / budget 2.0 s | RS k<=64 20% | 5.25 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.3 | 28.4 | 443 |
| Drop500 /10s / RTT 60 / budget 2.0 s | adaptive RS | 5.25 | 0.0006 | 0.25 | 0.22 (worst 1.20) | 0.00 | 0.0 | 5.3 | 502 |
| Drop500 /10s / RTT 60 / budget 4.0 s | none (NACK only) | 5.25 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 5.3 | 504 |
| Drop500 /10s / RTT 60 / budget 4.0 s | RS k<=20 20% | 5.25 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.5 | 28.7 | 447 |
| Drop500 /10s / RTT 60 / budget 4.0 s | RS k<=64 20% | 5.25 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.3 | 28.4 | 442 |
| Drop500 /10s / RTT 60 / budget 4.0 s | adaptive RS | 5.25 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 5.3 | 501 |
| Drop500 /10s / RTT 150 / budget 0.8 s | none (NACK only) | 5.25 | 0.38 | 22.75 | 6.85 (worst 8.63) | 8.85 | 0.0 | 5.3 | 495 |
| Drop500 /10s / RTT 150 / budget 0.8 s | RS k<=20 20% | 5.25 | 0.19 | 11.00 | 4.18 (worst 4.63) | 4.35 | 23.5 | 28.6 | 439 |
| Drop500 /10s / RTT 150 / budget 0.8 s | RS k<=64 20% | 5.25 | 0.16 | 10.30 | 3.74 (worst 4.52) | 3.50 | 23.3 | 28.3 | 435 |
| Drop500 /10s / RTT 150 / budget 0.8 s | adaptive RS | 5.25 | 0.40 | 24.25 | 7.48 (worst 9.70) | 9.85 | 0.0 | 5.2 | 496 |
| Drop500 /10s / RTT 150 / budget 2.0 s | none (NACK only) | 5.25 | 0.0008 | 0.35 | 0.45 (worst 1.35) | 0.00 | 0.0 | 5.3 | 495 |
| Drop500 /10s / RTT 150 / budget 2.0 s | RS k<=20 20% | 5.26 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.5 | 28.7 | 439 |
| Drop500 /10s / RTT 150 / budget 2.0 s | RS k<=64 20% | 5.25 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.3 | 28.4 | 435 |
| Drop500 /10s / RTT 150 / budget 2.0 s | adaptive RS | 5.25 | 0.0009 | 0.35 | 0.45 (worst 1.80) | 0.00 | 0.0 | 5.3 | 496 |
| Drop500 /10s / RTT 150 / budget 4.0 s | none (NACK only) | 5.25 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 5.3 | 496 |
| Drop500 /10s / RTT 150 / budget 4.0 s | RS k<=20 20% | 5.25 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.5 | 28.7 | 439 |
| Drop500 /10s / RTT 150 / budget 4.0 s | RS k<=64 20% | 5.25 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.3 | 28.4 | 435 |
| Drop500 /10s / RTT 150 / budget 4.0 s | adaptive RS | 5.25 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 5.3 | 495 |
| Drop500 /10s / RTT 300 / budget 0.8 s | none (NACK only) | 5.25 | 2.53 | 64.50 | 8.98 (worst 10.72) | 65.85 | 0.0 | 4.1 | 421 |
| Drop500 /10s / RTT 300 / budget 0.8 s | RS k<=20 20% | 5.25 | 2.29 | 50.55 | 6.25 (worst 6.87) | 58.90 | 23.5 | 27.3 | 378 |
| Drop500 /10s / RTT 300 / budget 0.8 s | RS k<=64 20% | 5.25 | 2.25 | 49.40 | 6.21 (worst 6.87) | 58.55 | 23.3 | 27.1 | 374 |
| Drop500 /10s / RTT 300 / budget 0.8 s | adaptive RS | 5.25 | 2.57 | 66.25 | 9.21 (worst 11.74) | 66.00 | 0.0 | 4.1 | 421 |
| Drop500 /10s / RTT 300 / budget 2.0 s | none (NACK only) | 5.25 | 0.009 | 3.00 | 2.54 (worst 5.25) | 0.40 | 0.0 | 5.4 | 511 |
| Drop500 /10s / RTT 300 / budget 2.0 s | RS k<=20 20% | 5.25 | 0.003 | 0.90 | 0.88 (worst 2.32) | 0.10 | 23.5 | 28.7 | 439 |
| Drop500 /10s / RTT 300 / budget 2.0 s | RS k<=64 20% | 5.25 | 0.003 | 1.10 | 1.25 (worst 2.95) | 0.10 | 23.3 | 28.4 | 435 |
| Drop500 /10s / RTT 300 / budget 2.0 s | adaptive RS | 5.24 | 0.009 | 3.45 | 3.51 (worst 5.62) | 0.35 | 0.0 | 5.3 | 495 |
| Drop500 /10s / RTT 300 / budget 4.0 s | none (NACK only) | 5.25 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 5.4 | 506 |
| Drop500 /10s / RTT 300 / budget 4.0 s | RS k<=20 20% | 5.25 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.5 | 28.7 | 439 |
| Drop500 /10s / RTT 300 / budget 4.0 s | RS k<=64 20% | 5.25 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.3 | 28.3 | 438 |
| Drop500 /10s / RTT 300 / budget 4.0 s | adaptive RS | 5.25 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 5.3 | 501 |
| Drop500 /10s / RTT 600 / budget 0.8 s | none (NACK only) | 5.25 | 4.84 | 113.65 | 21.15 (worst 24.13) | 133.45 | 0.0 | 0.8 | 185 |
| Drop500 /10s / RTT 600 / budget 0.8 s | RS k<=20 20% | 5.25 | 4.76 | 90.65 | 7.65 (worst 8.15) | 133.55 | 23.5 | 24.1 | 181 |
| Drop500 /10s / RTT 600 / budget 0.8 s | RS k<=64 20% | 5.25 | 4.75 | 90.45 | 7.65 (worst 8.15) | 133.30 | 23.3 | 23.8 | 177 |
| Drop500 /10s / RTT 600 / budget 0.8 s | adaptive RS | 5.25 | 4.85 | 117.30 | 22.29 (worst 26.79) | 132.95 | 0.0 | 0.8 | 185 |
| Drop500 /10s / RTT 600 / budget 2.0 s | none (NACK only) | 5.25 | 0.034 | 12.90 | 8.50 (worst 10.65) | 0.65 | 0.0 | 5.3 | 505 |
| Drop500 /10s / RTT 600 / budget 2.0 s | RS k<=20 20% | 5.25 | 0.019 | 5.30 | 4.36 (worst 5.78) | 1.30 | 23.5 | 28.6 | 454 |
| Drop500 /10s / RTT 600 / budget 2.0 s | RS k<=64 20% | 5.25 | 0.018 | 5.10 | 4.26 (worst 6.52) | 0.70 | 23.3 | 28.3 | 447 |
| Drop500 /10s / RTT 600 / budget 2.0 s | adaptive RS | 5.25 | 0.035 | 13.40 | 9.06 (worst 10.78) | 1.35 | 0.0 | 5.3 | 506 |
| Drop500 /10s / RTT 600 / budget 4.0 s | none (NACK only) | 5.25 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 5.3 | 505 |
| Drop500 /10s / RTT 600 / budget 4.0 s | RS k<=20 20% | 5.25 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.5 | 28.6 | 454 |
| Drop500 /10s / RTT 600 / budget 4.0 s | RS k<=64 20% | 5.25 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.3 | 28.4 | 447 |
| Drop500 /10s / RTT 600 / budget 4.0 s | adaptive RS | 5.25 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 5.3 | 506 |

## E3: return-path loss (single link, forward GE-med, full NACK, 10 seeds)

| Case | Policy | Lost before repair % | Residual % | Video frames lost /min | Freeze s/min | Audio frames lost /min | Parity % | Total overhead % | Max queue ms |
|---|---|---|---|---|---|---|---|---|---|
| return = forward model / RTT 150 / budget 2.0 s | none (NACK only) | 2.14 | 0.0001 | 0.00 | 0.00 (worst 0.00) | 0.05 | 0.0 | 2.4 | 182 |
| return = forward model / RTT 150 / budget 2.0 s | RS k<=64 20% | 2.14 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.3 | 25.0 | 173 |
| return = forward model / RTT 150 / budget 2.0 s | adaptive RS | 2.14 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 2.4 | 183 |
| return = forward model / RTT 300 / budget 0.8 s | none (NACK only) | 2.13 | 0.073 | 5.05 | 3.27 (worst 6.32) | 1.80 | 0.0 | 2.4 | 181 |
| return = forward model / RTT 300 / budget 0.8 s | RS k<=64 20% | 2.13 | 0.071 | 2.65 | 1.44 (worst 2.74) | 1.65 | 23.3 | 24.9 | 173 |
| return = forward model / RTT 300 / budget 0.8 s | adaptive RS | 2.13 | 0.072 | 3.60 | 2.14 (worst 4.02) | 0.80 | 12.2 | 16.6 | 173 |
| return 20% uniform / RTT 150 / budget 2.0 s | none (NACK only) | 2.14 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 2.4 | 175 |
| return 20% uniform / RTT 150 / budget 2.0 s | RS k<=64 20% | 2.14 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.3 | 25.0 | 167 |
| return 20% uniform / RTT 150 / budget 2.0 s | adaptive RS | 2.14 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 2.4 | 174 |
| return 20% uniform / RTT 300 / budget 0.8 s | none (NACK only) | 2.13 | 0.31 | 49.80 | 21.59 (worst 23.20) | 8.75 | 0.0 | 2.1 | 171 |
| return 20% uniform / RTT 300 / budget 0.8 s | RS k<=64 20% | 2.13 | 0.40 | 32.90 | 15.67 (worst 18.00) | 9.40 | 23.3 | 24.8 | 166 |
| return 20% uniform / RTT 300 / budget 0.8 s | adaptive RS | 2.13 | 0.36 | 37.80 | 16.64 (worst 20.65) | 2.90 | 12.2 | 16.4 | 163 |
| return GE-heavy / RTT 150 / budget 2.0 s | none (NACK only) | 2.14 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 2.4 | 180 |
| return GE-heavy / RTT 150 / budget 2.0 s | RS k<=64 20% | 2.14 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.3 | 25.0 | 171 |
| return GE-heavy / RTT 150 / budget 2.0 s | adaptive RS | 2.14 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 2.4 | 181 |
| return GE-heavy / RTT 300 / budget 0.8 s | none (NACK only) | 2.13 | 0.14 | 10.80 | 6.47 (worst 8.20) | 3.75 | 0.0 | 2.3 | 181 |
| return GE-heavy / RTT 300 / budget 0.8 s | RS k<=64 20% | 2.13 | 0.13 | 6.50 | 3.54 (worst 5.12) | 3.75 | 23.3 | 24.9 | 174 |
| return GE-heavy / RTT 300 / budget 0.8 s | adaptive RS | 2.12 | 0.13 | 7.10 | 3.62 (worst 6.33) | 1.55 | 12.2 | 16.5 | 172 |

## E4: two bonded links (equal shares; one-way 30/45 ms and 2 s budget unless stated; h = capacity / wire rate; full NACK; dead link noticed after 300 ms; 10 seeds)

| Case | Policy | Lost before repair % | Residual % | Video frames lost /min | Freeze s/min | Audio frames lost /min | Parity % | Total overhead % | Max queue ms |
|---|---|---|---|---|---|---|---|---|---|
| both GE-med, h 1.25 | none (NACK only) | 2.16 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 2.5 | 174 |
| both GE-med, h 1.25 | dup key + audio (§4.6) | 2.13 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 13.8 | 281 |
| both GE-med, h 1.25 | RS k<=64 20% | 2.16 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.3 | 24.4 | 167 |
| both GE-med, h 1.25 | RS k<=64 20% + audio dup | 2.16 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.6 | 27.5 | 163 |
| both GE-med, h 1.25 | RS k<=64 50% + audio dup | 2.16 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 51.5 | 55.6 | 157 |
| both GE-heavy, h 1.25 | none (NACK only) | 6.95 | 0.0004 | 0.00 | 0.00 (worst 0.00) | 0.15 | 0.0 | 8.2 | 192 |
| both GE-heavy, h 1.25 | dup key + audio (§4.6) | 6.90 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 19.2 | 286 |
| both GE-heavy, h 1.25 | RS k<=64 20% | 6.95 | 0.0001 | 0.00 | 0.00 (worst 0.00) | 0.05 | 23.3 | 26.7 | 170 |
| both GE-heavy, h 1.25 | RS k<=64 20% + audio dup | 6.96 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.6 | 29.7 | 165 |
| both GE-heavy, h 1.25 | RS k<=64 50% + audio dup | 6.93 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 51.5 | 56.2 | 157 |
| A GE-heavy, B 0.2%, h 1.25 | none (NACK only) | 4.19 | 0.0001 | 0.00 | 0.00 (worst 0.00) | 0.05 | 0.0 | 4.7 | 173 |
| A GE-heavy, B 0.2%, h 1.25 | dup key + audio (§4.6) | 4.55 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 16.0 | 282 |
| A GE-heavy, B 0.2%, h 1.25 | RS k<=64 20% | 4.21 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.3 | 25.1 | 164 |
| A GE-heavy, B 0.2%, h 1.25 | RS k<=64 20% + audio dup | 4.22 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.6 | 28.2 | 160 |
| A GE-heavy, B 0.2%, h 1.25 | RS k<=64 50% + audio dup | 4.30 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 51.5 | 55.7 | 156 |
| A Drop200, B 0.2%, h 2.0 | none (NACK only) | 1.73 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 1.9 | 195 |
| A Drop200, B 0.2%, h 2.0 | dup key + audio (§4.6) | 1.83 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 13.4 | 312 |
| A Drop200, B 0.2%, h 2.0 | RS k<=64 20% | 1.81 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.3 | 24.8 | 198 |
| A Drop200, B 0.2%, h 2.0 | RS k<=64 20% + audio dup | 1.75 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.6 | 27.9 | 173 |
| A Drop200, B 0.2%, h 2.0 | RS k<=64 50% + audio dup | 1.91 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 51.5 | 56.6 | 168 |
| A Drop1000, B 0.2%, h 2.0 | none (NACK only) | 2.64 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 3.2 | 399 |
| A Drop1000, B 0.2%, h 2.0 | dup key + audio (§4.6) | 2.90 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 14.7 | 486 |
| A Drop1000, B 0.2%, h 2.0 | RS k<=64 20% | 2.73 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.3 | 25.8 | 373 |
| A Drop1000, B 0.2%, h 2.0 | RS k<=64 20% + audio dup | 2.68 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 23.6 | 28.9 | 366 |
| A Drop1000, B 0.2%, h 2.0 | RS k<=64 50% + audio dup | 2.90 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 51.5 | 57.4 | 324 |
| both GE-heavy, h 1.25, owd 150/200, 0.8 s | none (NACK only) | 6.87 | 0.93 | 165.40 | 39.68 (worst 41.65) | 24.70 | 0.0 | 6.4 | 208 |
| both GE-heavy, h 1.25, owd 150/200, 0.8 s | dup key + audio (§4.6) | 6.84 | 1.02 | 173.00 | 41.50 (worst 43.64) | 2.45 | 0.0 | 17.3 | 314 |
| both GE-heavy, h 1.25, owd 150/200, 0.8 s | RS k<=64 20% | 6.89 | 0.87 | 61.00 | 24.48 (worst 27.06) | 26.95 | 23.3 | 25.9 | 198 |
| both GE-heavy, h 1.25, owd 150/200, 0.8 s | RS k<=64 20% + audio dup | 6.91 | 0.82 | 61.75 | 25.36 (worst 28.48) | 2.55 | 23.6 | 29.0 | 195 |
| both GE-heavy, h 1.25, owd 150/200, 0.8 s | RS k<=64 50% + audio dup | 6.85 | 0.37 | 18.95 | 11.60 (worst 15.13) | 1.60 | 51.5 | 56.0 | 190 |
| A Drop1000, B 0.2%, h 2.0, owd 150/200, 0.8 s | none (NACK only) | 3.27 | 2.67 | 61.30 | 7.20 (worst 8.35) | 79.40 | 0.0 | 6.0 | 486 |
| A Drop1000, B 0.2%, h 2.0, owd 150/200, 0.8 s | dup key + audio (§4.6) | 3.35 | 0.70 | 23.25 | 5.83 (worst 6.92) | 0.10 | 0.0 | 16.8 | 574 |
| A Drop1000, B 0.2%, h 2.0, owd 150/200, 0.8 s | RS k<=64 20% | 3.33 | 1.51 | 34.00 | 5.74 (worst 6.65) | 42.10 | 23.3 | 29.0 | 475 |
| A Drop1000, B 0.2%, h 2.0, owd 150/200, 0.8 s | RS k<=64 20% + audio dup | 3.36 | 0.78 | 21.20 | 5.50 (worst 6.39) | 0.05 | 23.6 | 32.1 | 468 |
| A Drop1000, B 0.2%, h 2.0, owd 150/200, 0.8 s | RS k<=64 50% + audio dup | 3.31 | 0.39 | 11.20 | 2.86 (worst 3.88) | 0.00 | 51.5 | 60.0 | 403 |

## E5: per class (single link, full NACK, 10 seeds)

| Case | Policy | Lost before repair % | Residual % | Video frames lost /min | Freeze s/min | Audio frames lost /min | Parity % | Total overhead % | Max queue ms |
|---|---|---|---|---|---|---|---|---|---|
| GE-long 60ms bursts / RTT 300 / budget 0.8 s | none (NACK only) | 2.58 | 0.12 | 8.45 | 3.87 (worst 4.82) | 3.75 | 0.0 | 2.7 | 232 |
| GE-long 60ms bursts / RTT 300 / budget 0.8 s | audio dup +30 ms only | 2.56 | 0.12 | 8.60 | 4.31 (worst 5.43) | 2.00 | 0.0 | 5.1 | 230 |
| GE-long 60ms bursts / RTT 300 / budget 0.8 s | RS 30% keyframes only | 2.56 | 0.12 | 8.75 | 4.16 (worst 5.78) | 3.25 | 2.8 | 5.4 | 257 |
| GE-long 60ms bursts / RTT 300 / budget 0.8 s | RS 20% all video | 2.57 | 0.11 | 5.50 | 2.17 (worst 4.03) | 3.30 | 23.3 | 25.5 | 211 |
| GE-long 60ms bursts / RTT 300 / budget 0.8 s | RS 20% all video + audio dup | 2.57 | 0.11 | 5.50 | 2.24 (worst 3.38) | 1.65 | 23.6 | 28.6 | 206 |
| GE-long 60ms bursts / RTT 300 / budget 0.8 s | adaptive RS | 2.58 | 0.11 | 6.15 | 2.83 (worst 4.20) | 1.65 | 13.4 | 18.2 | 217 |
| GE-heavy 30ms/300ms / RTT 300 / budget 0.8 s | none (NACK only) | 6.94 | 0.65 | 79.00 | 27.32 (worst 29.22) | 17.45 | 0.0 | 7.4 | 189 |
| GE-heavy 30ms/300ms / RTT 300 / budget 0.8 s | audio dup +30 ms only | 6.92 | 0.59 | 72.15 | 27.12 (worst 29.46) | 4.25 | 0.0 | 9.7 | 184 |
| GE-heavy 30ms/300ms / RTT 300 / budget 0.8 s | RS 30% keyframes only | 6.95 | 0.68 | 72.60 | 26.71 (worst 31.02) | 17.80 | 2.8 | 9.6 | 226 |
| GE-heavy 30ms/300ms / RTT 300 / budget 0.8 s | RS 20% all video | 6.95 | 0.64 | 39.60 | 17.18 (worst 18.87) | 16.80 | 23.3 | 28.2 | 175 |
| GE-heavy 30ms/300ms / RTT 300 / budget 0.8 s | RS 20% all video + audio dup | 6.91 | 0.61 | 38.90 | 17.59 (worst 22.35) | 4.55 | 23.6 | 31.3 | 173 |
| GE-heavy 30ms/300ms / RTT 300 / budget 0.8 s | adaptive RS | 6.96 | 0.58 | 35.15 | 16.52 (worst 19.39) | 4.05 | 29.7 | 37.3 | 169 |
| GE-heavy 30ms/300ms / RTT 60 / budget 2.0 s | none (NACK only) | 6.93 | 0.0002 | 0.00 | 0.00 (worst 0.00) | 0.10 | 0.0 | 8.0 | 218 |
| GE-heavy 30ms/300ms / RTT 60 / budget 2.0 s | audio dup +30 ms only | 6.91 | 0.0004 | 0.05 | 0.00 (worst 0.02) | 0.10 | 0.0 | 10.2 | 207 |
| GE-heavy 30ms/300ms / RTT 60 / budget 2.0 s | RS 30% keyframes only | 6.92 | 0.0008 | 0.05 | 0.00 (worst 0.02) | 0.20 | 2.8 | 10.4 | 231 |
| GE-heavy 30ms/300ms / RTT 60 / budget 2.0 s | RS 20% all video | 6.92 | 0.002 | 0.10 | 0.00 (worst 0.02) | 0.20 | 23.3 | 28.6 | 190 |
| GE-heavy 30ms/300ms / RTT 60 / budget 2.0 s | RS 20% all video + audio dup | 6.93 | 0.001 | 0.05 | 0.00 (worst 0.02) | 0.10 | 23.6 | 31.8 | 185 |
| GE-heavy 30ms/300ms / RTT 60 / budget 2.0 s | adaptive RS | 6.90 | 0.0005 | 0.05 | 0.00 (worst 0.02) | 0.10 | 0.0 | 8.0 | 217 |
| U5 uniform 5% / RTT 600 / budget 2.0 s | none (NACK only) | 5.04 | 0.11 | 41.35 | 27.95 (worst 31.60) | 3.50 | 0.0 | 6.3 | 146 |
| U5 uniform 5% / RTT 600 / budget 2.0 s | audio dup +30 ms only | 5.02 | 0.10 | 41.65 | 29.33 (worst 33.69) | 0.30 | 0.0 | 8.5 | 142 |
| U5 uniform 5% / RTT 600 / budget 2.0 s | RS 30% keyframes only | 5.02 | 0.12 | 47.65 | 29.19 (worst 33.75) | 3.20 | 2.8 | 8.7 | 181 |
| U5 uniform 5% / RTT 600 / budget 2.0 s | RS 20% all video | 5.05 | 0.013 | 0.35 | 0.40 (worst 1.22) | 3.00 | 23.3 | 23.5 | 143 |
| U5 uniform 5% / RTT 600 / budget 2.0 s | RS 20% all video + audio dup | 5.04 | 0.003 | 0.20 | 0.32 (worst 1.72) | 0.20 | 23.6 | 26.5 | 140 |
| U5 uniform 5% / RTT 600 / budget 2.0 s | adaptive RS | 5.04 | 0.002 | 0.20 | 0.25 (worst 0.95) | 0.15 | 23.1 | 26.1 | 141 |

## E6: 2.5 Mbit/s (single link, full NACK, 10 seeds)

| Case | Policy | Lost before repair % | Residual % | Video frames lost /min | Freeze s/min | Audio frames lost /min | Parity % | Total overhead % | Max queue ms |
|---|---|---|---|---|---|---|---|---|---|
| GE-med 20ms bursts / RTT 60 / budget 2.0 s | none (NACK only) | 2.12 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 2.3 | 186 |
| GE-med 20ms bursts / RTT 60 / budget 2.0 s | XOR row k=5 (20%) | 2.14 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 27.3 | 29.2 | 182 |
| GE-med 20ms bursts / RTT 60 / budget 2.0 s | RS k<=20 20% | 2.13 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 27.3 | 28.9 | 178 |
| GE-med 20ms bursts / RTT 60 / budget 2.0 s | RS k<=64 20% | 2.13 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 27.3 | 28.8 | 178 |
| GE-med 20ms bursts / RTT 60 / budget 2.0 s | adaptive RS | 2.11 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 2.3 | 186 |
| GE-heavy 30ms/300ms / RTT 60 / budget 2.0 s | none (NACK only) | 6.94 | 0 | 0.00 | 0.00 (worst 0.00) | 0.00 | 0.0 | 7.9 | 223 |
| GE-heavy 30ms/300ms / RTT 60 / budget 2.0 s | XOR row k=5 (20%) | 6.96 | 0.0003 | 0.00 | 0.00 (worst 0.00) | 0.05 | 27.3 | 33.2 | 219 |
| GE-heavy 30ms/300ms / RTT 60 / budget 2.0 s | RS k<=20 20% | 6.95 | 0.002 | 0.10 | 0.00 (worst 0.02) | 0.20 | 27.3 | 32.5 | 207 |
| GE-heavy 30ms/300ms / RTT 60 / budget 2.0 s | RS k<=64 20% | 6.99 | 0.0003 | 0.00 | 0.00 (worst 0.00) | 0.05 | 27.3 | 32.3 | 205 |
| GE-heavy 30ms/300ms / RTT 60 / budget 2.0 s | adaptive RS | 6.90 | 0.001 | 0.05 | 0.00 (worst 0.02) | 0.20 | 0.0 | 7.8 | 229 |
| GE-heavy 30ms/300ms / RTT 300 / budget 0.8 s | none (NACK only) | 6.96 | 0.73 | 55.10 | 23.14 (worst 25.87) | 20.95 | 0.0 | 7.3 | 195 |
| GE-heavy 30ms/300ms / RTT 300 / budget 0.8 s | XOR row k=5 (20%) | 6.94 | 0.76 | 43.70 | 19.15 (worst 22.15) | 22.30 | 27.3 | 32.5 | 189 |
| GE-heavy 30ms/300ms / RTT 300 / budget 0.8 s | RS k<=20 20% | 6.94 | 0.78 | 36.55 | 17.11 (worst 20.58) | 22.50 | 27.3 | 32.0 | 188 |
| GE-heavy 30ms/300ms / RTT 300 / budget 0.8 s | RS k<=64 20% | 6.97 | 0.77 | 34.85 | 16.24 (worst 19.55) | 22.65 | 27.3 | 31.9 | 185 |
| GE-heavy 30ms/300ms / RTT 300 / budget 0.8 s | adaptive RS | 7.00 | 0.64 | 31.60 | 15.11 (worst 19.27) | 6.75 | 33.8 | 45.2 | 178 |
| U5 uniform 5% / RTT 300 / budget 0.8 s | none (NACK only) | 5.08 | 0.24 | 35.30 | 20.38 (worst 24.73) | 7.40 | 0.0 | 5.6 | 147 |
| U5 uniform 5% / RTT 300 / budget 0.8 s | XOR row k=5 (20%) | 5.09 | 0.10 | 4.80 | 3.49 (worst 5.35) | 9.15 | 27.3 | 28.2 | 147 |
| U5 uniform 5% / RTT 300 / budget 0.8 s | RS k<=20 20% | 5.07 | 0.068 | 0.85 | 0.60 (worst 1.94) | 9.30 | 27.3 | 27.8 | 146 |
| U5 uniform 5% / RTT 300 / budget 0.8 s | RS k<=64 20% | 5.05 | 0.072 | 1.10 | 0.83 (worst 1.94) | 9.35 | 27.3 | 27.8 | 146 |
| U5 uniform 5% / RTT 300 / budget 0.8 s | adaptive RS | 5.11 | 0.031 | 2.25 | 1.59 (worst 2.87) | 1.00 | 28.2 | 35.4 | 140 |

## E7: FEC block span vs burst length (single link, 6 Mbit/s, full NACK, 10 seeds)

| Case | Policy | Lost before repair % | Residual % | Video frames lost /min | Freeze s/min | Audio frames lost /min | Parity % | Total overhead % | Max queue ms |
|---|---|---|---|---|---|---|---|---|---|
| GE-med 20ms bursts / RTT 300 / budget 0.8 s | none (NACK only) | 2.13 | 0.073 | 5.05 | 3.27 (worst 6.32) | 1.80 | 0.0 | 2.4 | 181 |
| GE-med 20ms bursts / RTT 300 / budget 0.8 s | RS per frame k<=64 20% | 2.13 | 0.071 | 2.65 | 1.44 (worst 2.74) | 1.65 | 23.3 | 24.9 | 173 |
| GE-med 20ms bursts / RTT 300 / budget 0.8 s | RS span 100 ms 20% | 2.11 | 0.082 | 3.10 | 1.35 (worst 2.24) | 1.85 | 20.5 | 21.3 | 165 |
| GE-med 20ms bursts / RTT 300 / budget 0.8 s | RS span 100 ms 40% | 2.07 | 0.049 | 1.60 | 0.66 (worst 1.15) | 2.10 | 40.8 | 41.2 | 161 |
| GE-med 20ms bursts / RTT 300 / budget 0.8 s | RS span 200 ms 20% | 2.11 | 0.067 | 1.90 | 0.82 (worst 1.73) | 2.30 | 20.2 | 20.6 | 162 |
| GE-med 20ms bursts / RTT 300 / budget 0.8 s | RS span 200 ms 40% | 2.10 | 0.022 | 0.50 | 0.21 (worst 0.57) | 2.35 | 40.8 | 41.0 | 175 |
| GE-med 20ms bursts / RTT 300 / budget 0.8 s | RS span 400 ms 20% | 2.12 | 0.081 | 2.15 | 0.61 (worst 1.94) | 2.25 | 20.2 | 20.4 | 182 |
| GE-med 20ms bursts / RTT 300 / budget 0.8 s | RS span 400 ms 40% | 2.18 | 0.008 | 0.00 | 0.00 (worst 0.00) | 2.65 | 40.8 | 40.9 | 213 |
| GE-long 60ms bursts / RTT 300 / budget 0.8 s | none (NACK only) | 2.58 | 0.12 | 8.45 | 3.87 (worst 4.82) | 3.75 | 0.0 | 2.7 | 232 |
| GE-long 60ms bursts / RTT 300 / budget 0.8 s | RS per frame k<=64 20% | 2.57 | 0.11 | 5.50 | 2.17 (worst 4.03) | 3.30 | 23.3 | 25.5 | 211 |
| GE-long 60ms bursts / RTT 300 / budget 0.8 s | RS span 100 ms 20% | 2.57 | 0.16 | 6.55 | 2.13 (worst 3.58) | 3.60 | 20.5 | 22.1 | 197 |
| GE-long 60ms bursts / RTT 300 / budget 0.8 s | RS span 100 ms 40% | 2.56 | 0.13 | 4.10 | 1.39 (worst 2.30) | 3.55 | 40.8 | 41.9 | 182 |
| GE-long 60ms bursts / RTT 300 / budget 0.8 s | RS span 200 ms 20% | 2.61 | 0.18 | 7.00 | 1.78 (worst 3.06) | 3.75 | 20.2 | 21.3 | 192 |
| GE-long 60ms bursts / RTT 300 / budget 0.8 s | RS span 200 ms 40% | 2.61 | 0.14 | 4.65 | 1.11 (worst 2.77) | 3.45 | 40.8 | 41.4 | 184 |
| GE-long 60ms bursts / RTT 300 / budget 0.8 s | RS span 400 ms 20% | 2.61 | 0.30 | 9.55 | 2.90 (worst 4.25) | 3.55 | 20.2 | 20.9 | 208 |
| GE-long 60ms bursts / RTT 300 / budget 0.8 s | RS span 400 ms 40% | 2.56 | 0.29 | 8.35 | 1.40 (worst 2.82) | 3.55 | 40.8 | 41.1 | 219 |
| GE-long 60ms bursts / RTT 600 / budget 2.0 s | none (NACK only) | 2.60 | 0.017 | 1.55 | 1.44 (worst 3.43) | 0.50 | 0.0 | 3.0 | 250 |
| GE-long 60ms bursts / RTT 600 / budget 2.0 s | RS per frame k<=64 20% | 2.60 | 0.022 | 1.50 | 1.32 (worst 2.18) | 0.70 | 23.3 | 25.8 | 222 |
| GE-long 60ms bursts / RTT 600 / budget 2.0 s | RS span 100 ms 20% | 2.57 | 0.021 | 1.05 | 0.75 (worst 1.75) | 0.60 | 20.5 | 22.4 | 210 |
| GE-long 60ms bursts / RTT 600 / budget 2.0 s | RS span 100 ms 40% | 2.58 | 0.012 | 0.45 | 0.33 (worst 0.92) | 0.30 | 40.8 | 42.1 | 188 |
| GE-long 60ms bursts / RTT 600 / budget 2.0 s | RS span 200 ms 20% | 2.63 | 0.014 | 0.50 | 0.28 (worst 2.05) | 0.65 | 20.2 | 21.6 | 201 |
| GE-long 60ms bursts / RTT 600 / budget 2.0 s | RS span 200 ms 40% | 2.61 | 0.005 | 0.15 | 0.07 (worst 0.65) | 0.10 | 40.8 | 41.5 | 199 |
| GE-long 60ms bursts / RTT 600 / budget 2.0 s | RS span 400 ms 20% | 2.60 | 0.040 | 1.55 | 0.34 (worst 1.00) | 0.55 | 20.2 | 21.0 | 202 |
| GE-long 60ms bursts / RTT 600 / budget 2.0 s | RS span 400 ms 40% | 2.55 | 0.002 | 0.15 | 0.28 (worst 0.95) | 0.30 | 40.8 | 41.1 | 222 |
| GE-heavy 30ms/300ms / RTT 300 / budget 0.8 s | none (NACK only) | 6.94 | 0.65 | 79.00 | 27.32 (worst 29.22) | 17.45 | 0.0 | 7.4 | 189 |
| GE-heavy 30ms/300ms / RTT 300 / budget 0.8 s | RS per frame k<=64 20% | 6.95 | 0.64 | 39.60 | 17.18 (worst 18.87) | 16.80 | 23.3 | 28.2 | 175 |
| GE-heavy 30ms/300ms / RTT 300 / budget 0.8 s | RS span 100 ms 20% | 6.98 | 0.65 | 31.90 | 10.52 (worst 12.70) | 15.45 | 20.5 | 23.2 | 170 |
| GE-heavy 30ms/300ms / RTT 300 / budget 0.8 s | RS span 100 ms 40% | 6.98 | 0.43 | 16.75 | 5.58 (worst 8.92) | 15.50 | 40.8 | 42.2 | 169 |
| GE-heavy 30ms/300ms / RTT 300 / budget 0.8 s | RS span 200 ms 20% | 6.91 | 0.74 | 34.65 | 8.07 (worst 9.60) | 15.45 | 20.2 | 21.8 | 166 |
| GE-heavy 30ms/300ms / RTT 300 / budget 0.8 s | RS span 200 ms 40% | 6.88 | 0.35 | 11.60 | 2.46 (worst 3.52) | 22.05 | 40.8 | 41.4 | 176 |
| GE-heavy 30ms/300ms / RTT 300 / budget 0.8 s | RS span 400 ms 20% | 6.90 | 0.99 | 39.85 | 7.33 (worst 10.35) | 19.70 | 20.2 | 21.0 | 189 |
| GE-heavy 30ms/300ms / RTT 300 / budget 0.8 s | RS span 400 ms 40% | 6.93 | 0.35 | 9.70 | 1.22 (worst 2.68) | 25.20 | 40.8 | 41.1 | 213 |

# fec-sim bench (this PC, single thread, shard 1152 B, 3 repetitions, machine shared with other sessions)

Throughput in MB/s of source (media) data. CPU share = one core's share needed for 6 Mbit/s (0.75 MB/s) at the median.

| Codec | k | m | Op | MB/s (3 runs) | Median MB/s | Core share at 6 Mbit/s |
|---|---|---|---|---|---|---|
| XOR | 5 | 1 | encode | 7533 / 7586 / 7671 | 7586 | 0.010 % |
| XOR | 5 | 1 | decode 1 lost | 9155 / 9433 / 9627 | 9433 | 0.008 % |
| XOR | 10 | 1 | encode | 7538 / 7551 / 7596 | 7551 | 0.010 % |
| XOR | 10 | 1 | decode 1 lost | 8139 / 8269 / 8420 | 8269 | 0.009 % |
| XOR | 20 | 1 | encode | 7344 / 7664 / 7716 | 7664 | 0.010 % |
| XOR | 20 | 1 | decode 1 lost | 7947 / 8134 / 8209 | 8134 | 0.009 % |
| reed-solomon-simd 3.1 | 10 | 2 | encode | 30280 / 30403 / 30751 | 30403 | 0.002 % |
| reed-solomon-simd 3.1 | 10 | 2 | decode 2 lost | 138 / 139 / 139 | 139 | 0.540 % |
| reed-solomon-simd 3.1 | 20 | 2 | encode | 26463 / 28345 / 28518 | 28345 | 0.003 % |
| reed-solomon-simd 3.1 | 20 | 2 | decode 2 lost | 265 / 267 / 272 | 267 | 0.281 % |
| reed-solomon-simd 3.1 | 20 | 4 | encode | 21260 / 21883 / 22140 | 21883 | 0.003 % |
| reed-solomon-simd 3.1 | 20 | 4 | decode 4 lost | 262 / 264 / 272 | 264 | 0.284 % |
| reed-solomon-simd 3.1 | 64 | 7 | encode | 16594 / 16731 / 16848 | 16731 | 0.004 % |
| reed-solomon-simd 3.1 | 64 | 7 | decode 7 lost | 689 / 695 / 702 | 695 | 0.108 % |
| reed-solomon-simd 3.1 | 64 | 13 | encode | 13517 / 13699 / 13861 | 13699 | 0.005 % |
| reed-solomon-simd 3.1 | 64 | 13 | decode 13 lost | 685 / 694 / 701 | 694 | 0.108 % |
| reed-solomon-simd 3.1 | 128 | 26 | encode | 11753 / 11891 / 11907 | 11891 | 0.006 % |
| reed-solomon-simd 3.1 | 128 | 26 | decode 26 lost | 1070 / 1073 / 1074 | 1073 | 0.070 % |
| reed-solomon-erasure 6.0 | 10 | 2 | encode | 3220 / 3242 / 3265 | 3242 | 0.023 % |
| reed-solomon-erasure 6.0 | 10 | 2 | decode 2 lost (incl. clone) | 2783 / 2788 / 2818 | 2788 | 0.027 % |
| reed-solomon-erasure 6.0 | 20 | 2 | encode | 3119 / 3212 / 3281 | 3212 | 0.023 % |
| reed-solomon-erasure 6.0 | 20 | 2 | decode 2 lost (incl. clone) | 2807 / 2841 / 2876 | 2841 | 0.026 % |
| reed-solomon-erasure 6.0 | 20 | 4 | encode | 1635 / 1654 / 1667 | 1654 | 0.045 % |
| reed-solomon-erasure 6.0 | 20 | 4 | decode 4 lost (incl. clone) | 1500 / 1507 / 1529 | 1507 | 0.050 % |
| reed-solomon-erasure 6.0 | 64 | 7 | encode | 947 / 949 / 959 | 949 | 0.079 % |
| reed-solomon-erasure 6.0 | 64 | 7 | decode 7 lost (incl. clone) | 901 / 915 / 916 | 915 | 0.082 % |
| reed-solomon-erasure 6.0 | 64 | 13 | encode | 512 / 518 / 520 | 518 | 0.145 % |
| reed-solomon-erasure 6.0 | 64 | 13 | decode 13 lost (incl. clone) | 488 / 492 / 498 | 492 | 0.152 % |
| reed-solomon-erasure 6.0 | 128 | 26 | encode | 237 / 247 / 257 | 247 | 0.304 % |
| reed-solomon-erasure 6.0 | 128 | 26 | decode 26 lost (incl. clone) | 240 / 244 / 245 | 244 | 0.308 % |
| raptorq 2.0 | 20 | 4 | encode | 835 / 882 / 903 | 882 | 0.085 % |
| raptorq 2.0 | 20 | 4 | decode 4 lost | 872 / 919 / 942 | 919 | 0.082 % |
| raptorq 2.0 | 64 | 13 | encode | 931 / 934 / 940 | 934 | 0.080 % |
| raptorq 2.0 | 64 | 13 | decode 13 lost | 1031 / 1048 / 1138 | 1048 | 0.072 % |
| raptorq 2.0 | 128 | 26 | encode | 824 / 860 / 882 | 860 | 0.087 % |
| raptorq 2.0 | 128 | 26 | decode 26 lost | 868 / 890 / 894 | 890 | 0.084 % |

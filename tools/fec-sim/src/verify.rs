//! Checks that the simulation's decode rules match real codecs:
//! - MDS rule (a block decodes iff received data + parity >= k) against
//!   reed-solomon-simd, byte for byte;
//! - the XOR matrix peeling rule (`sim::mat_peel`) against byte-level XOR
//!   decoding of row/column parity.

use crate::bench::{SHARD, xor_into};
use crate::loss::Rng;
use crate::sim::mat_peel;

pub fn run() {
    let mut rng = Rng::new(99);
    let mut checked = 0usize;
    let mut decoded = 0usize;
    for trial in 0..3000 {
        let k = [3usize, 5, 10, 20, 64][trial % 5];
        let m = 1 + (rng.u64() as usize % (k / 2 + 1));
        let data: Vec<Vec<u8>> = (0..k).map(|_| (0..SHARD).map(|_| rng.u64() as u8).collect()).collect();
        let rec = reed_solomon_simd::encode(k, m, &data).unwrap();
        let p_loss = rng.f64() * 0.5;
        let have_d: Vec<bool> = (0..k).map(|_| !rng.chance(p_loss)).collect();
        let have_r: Vec<bool> = (0..m).map(|_| !rng.chance(p_loss)).collect();
        let rx = have_d.iter().filter(|&&h| h).count() + have_r.iter().filter(|&&h| h).count();
        let predicted = rx >= k;
        if have_d.iter().all(|&h| h) {
            continue; // nothing to decode
        }
        let res = reed_solomon_simd::decode(
            k,
            m,
            data.iter().enumerate().filter(|(i, _)| have_d[*i]).map(|(i, s)| (i, s)),
            rec.iter().enumerate().filter(|(i, _)| have_r[*i]).map(|(i, s)| (i, s)),
        );
        match res {
            Ok(map) => {
                assert!(predicted, "decoded although rx {rx} < k {k}");
                for (i, s) in map {
                    assert_eq!(s, data[i], "RS restored shard {i} differs");
                }
                decoded += 1;
            }
            Err(_) => assert!(!predicted, "failed although rx {rx} >= k {k}"),
        }
        checked += 1;
    }
    println!("RS (reed-solomon-simd): {checked} loss patterns, {decoded} decoded, MDS rule held in all, restored bytes identical");

    // XOR matrix.
    let mut mats = 0usize;
    let mut rebuilt = 0usize;
    for trial in 0..3000 {
        let l = [4usize, 5, 10][trial % 3];
        let n = 1 + rng.u64() as usize % (l * 10);
        let rows = trial % 2 == 0;
        let data: Vec<Vec<u8>> = (0..n).map(|_| (0..SHARD).map(|_| rng.u64() as u8).collect()).collect();
        let nrows = n.div_ceil(l);
        let ncols = n.min(l);
        let row_par = if rows { nrows } else { 0 };
        let mut par: Vec<Vec<u8>> = Vec::new();
        if rows {
            for r in 0..nrows {
                let mut p = vec![0u8; SHARD];
                for s in &data[r * l..((r + 1) * l).min(n)] {
                    xor_into(&mut p, s);
                }
                par.push(p);
            }
        }
        for c in 0..ncols {
            let mut p = vec![0u8; SHARD];
            for i in (c..n).step_by(l) {
                xor_into(&mut p, &data[i]);
            }
            par.push(p);
        }
        let p_loss = rng.f64() * 0.4;
        let mut avail: Vec<bool> = (0..n).map(|_| !rng.chance(p_loss)).collect();
        let par_rx: Vec<bool> = (0..par.len()).map(|_| !rng.chance(p_loss)).collect();
        // Real decode: rebuild bytes by peeling on actual buffers.
        let mut got: Vec<Option<Vec<u8>>> = (0..n).map(|i| avail[i].then(|| data[i].clone())).collect();
        let mut progress = true;
        while progress {
            progress = false;
            let mut groups: Vec<(usize, Vec<usize>)> = Vec::new();
            if rows {
                for r in 0..nrows {
                    groups.push((r, (r * l..((r + 1) * l).min(n)).collect()));
                }
            }
            for c in 0..ncols {
                groups.push((row_par + c, (c..n).step_by(l).collect()));
            }
            for (pi, idx) in groups {
                if !par_rx[pi] {
                    continue;
                }
                let miss: Vec<usize> = idx.iter().copied().filter(|&i| got[i].is_none()).collect();
                if miss.len() == 1 {
                    let mut acc = par[pi].clone();
                    for &i in &idx {
                        if let Some(s) = &got[i] {
                            xor_into(&mut acc, s);
                        }
                    }
                    assert_eq!(acc, data[miss[0]], "XOR rebuild differs");
                    got[miss[0]] = Some(acc);
                    progress = true;
                    rebuilt += 1;
                }
            }
        }
        mat_peel(n, l, rows, &mut avail, &par_rx);
        for i in 0..n {
            assert_eq!(avail[i], got[i].is_some(), "sim peeling disagrees with byte-level XOR at {i}");
        }
        mats += 1;
    }
    println!("XOR matrix: {mats} loss patterns, {rebuilt} packets rebuilt byte-exact, sim::mat_peel agreed on every packet");
}

use super::*;

// ---------------------------------------------------------------------------
// CABAC (HEVC 9.3.4.3; the same engine as H.264 9.3.4)

/// `rangeTabLps[pStateIdx][qRangeIdx]` (H.264 Table 9-44, HEVC Table 9-52).
const RANGE_TAB_LPS: [[u8; 4]; 64] = [
    [128, 176, 208, 240],
    [128, 167, 197, 227],
    [128, 158, 187, 216],
    [123, 150, 178, 205],
    [116, 142, 169, 195],
    [111, 135, 160, 185],
    [105, 128, 152, 175],
    [100, 122, 144, 166],
    [95, 116, 137, 158],
    [90, 110, 130, 150],
    [85, 104, 123, 142],
    [81, 99, 117, 135],
    [77, 94, 111, 128],
    [73, 89, 105, 122],
    [69, 85, 100, 116],
    [66, 80, 95, 110],
    [62, 76, 90, 104],
    [59, 72, 86, 99],
    [56, 69, 81, 94],
    [53, 65, 77, 89],
    [51, 62, 73, 85],
    [48, 59, 69, 80],
    [46, 56, 66, 76],
    [43, 53, 63, 72],
    [41, 50, 59, 69],
    [39, 48, 56, 65],
    [37, 45, 54, 62],
    [35, 43, 51, 59],
    [33, 41, 48, 56],
    [32, 39, 46, 53],
    [30, 37, 43, 50],
    [29, 35, 41, 48],
    [27, 33, 39, 45],
    [26, 31, 37, 43],
    [24, 30, 35, 41],
    [23, 28, 33, 39],
    [22, 27, 32, 37],
    [21, 26, 30, 35],
    [20, 24, 29, 33],
    [19, 23, 27, 31],
    [18, 22, 26, 30],
    [17, 21, 25, 28],
    [16, 20, 23, 27],
    [15, 19, 22, 25],
    [14, 18, 21, 24],
    [14, 17, 20, 23],
    [13, 16, 19, 22],
    [12, 15, 18, 21],
    [12, 14, 17, 20],
    [11, 14, 16, 19],
    [11, 13, 15, 18],
    [10, 12, 15, 17],
    [10, 12, 14, 16],
    [9, 11, 13, 15],
    [9, 11, 12, 14],
    [8, 10, 12, 14],
    [8, 9, 11, 13],
    [7, 9, 11, 12],
    [7, 9, 10, 12],
    [7, 8, 10, 11],
    [6, 8, 9, 11],
    [6, 7, 9, 10],
    [6, 7, 8, 9],
    [2, 2, 2, 2],
];

/// `transIdxLps` (H.264 Table 9-45, HEVC Table 9-53).
const TRANS_IDX_LPS: [u8; 64] = [
    0, 0, 1, 2, 2, 4, 4, 5, 6, 7, 8, 9, 9, 11, 11, 12, 13, 13, 15, 15, 16, 16, 18, 18, 19, 19, 21,
    21, 22, 22, 23, 24, 24, 25, 26, 26, 27, 27, 28, 29, 29, 30, 30, 30, 31, 32, 32, 33, 33, 33, 34,
    34, 35, 35, 35, 36, 36, 36, 37, 37, 37, 38, 38, 63,
];

/// One context variable.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Ctx {
    pub(super) state: u8,
    pub(super) mps: u8,
}

impl Ctx {
    /// HEVC 9.3.2.2 from an `initValue` at `qp`.
    pub(super) fn init(init_value: u8, qp: i32) -> Self {
        let slope = i32::from(init_value >> 4);
        let offset = i32::from(init_value & 15);
        let m = slope * 5 - 45;
        let n = (offset << 3) - 16;
        let pre = (((m * qp.clamp(0, 51)) >> 4) + n).clamp(1, 126);
        if pre <= 63 {
            Ctx {
                state: (63 - pre) as u8,
                mps: 0,
            }
        } else {
            Ctx {
                state: (pre - 64) as u8,
                mps: 1,
            }
        }
    }
}

/// The arithmetic encoder of H.264 9.3.4.2 (`InitEncoder`, `EncodeDecision`,
/// `EncodeTerminate`, `EncodeFlush`).
struct Cabac {
    low: u32,
    range: u32,
    first: bool,
    outstanding: u32,
    w: BitWriter,
}

impl Cabac {
    fn new(w: BitWriter) -> Self {
        Self {
            low: 0,
            range: 510,
            first: true,
            outstanding: 0,
            w,
        }
    }

    fn put_bit(&mut self, b: u32) {
        if self.first {
            self.first = false;
        } else {
            self.w.bit(b);
        }
        while self.outstanding > 0 {
            self.w.bit(1 - b);
            self.outstanding -= 1;
        }
    }

    fn renorm(&mut self) {
        while self.range < 256 {
            if self.low < 256 {
                self.put_bit(0);
            } else if self.low >= 512 {
                self.low -= 512;
                self.put_bit(1);
            } else {
                self.low -= 256;
                self.outstanding += 1;
            }
            self.range <<= 1;
            self.low <<= 1;
        }
    }

    fn decision(&mut self, ctx: &mut Ctx, bin: u8) {
        let q = ((self.range >> 6) & 3) as usize;
        let lps = u32::from(RANGE_TAB_LPS[usize::from(ctx.state)][q]);
        self.range -= lps;
        if bin != ctx.mps {
            self.low += self.range;
            self.range = lps;
            if ctx.state == 0 {
                ctx.mps = 1 - ctx.mps;
            }
            ctx.state = TRANS_IDX_LPS[usize::from(ctx.state)];
        } else if ctx.state < 62 {
            ctx.state += 1;
        }
        self.renorm();
    }

    fn terminate(&mut self, bin: u8) {
        self.range -= 2;
        if bin != 0 {
            self.low += self.range;
            self.flush();
        } else {
            self.renorm();
        }
    }

    /// The last bit it writes is the `rbsp_stop_one_bit` of the slice
    /// (H.264 9.3.4.5).
    fn flush(&mut self) {
        self.range = 2;
        self.renorm();
        self.put_bit((self.low >> 9) & 1);
        self.w.bits(((self.low >> 7) & 3) | 1, 2);
    }
}

/// HEVC `slice_segment_data()` of a picture of skipped coding units, after
/// the slice header in `w` (byte aligned).
pub(super) fn hevc_skip_slice_data(sps: &HevcSps, w: BitWriter) -> BitWriter {
    // initType 1 (P, cabac_init_flag 0), SliceQpY 26 (Tables 9-11, 9-13).
    const SPLIT_CU_FLAG: [u8; 3] = [107, 139, 126];
    const CU_SKIP_FLAG: [u8; 3] = [197, 185, 201];
    struct Coder<'a> {
        sps: &'a HevcSps,
        cabac: Cabac,
        split: [Ctx; 3],
        skip: [Ctx; 3],
        /// CtDepth per minimum coding block.
        depth: Vec<u8>,
        stride: usize,
    }
    impl Coder<'_> {
        fn depth_at(&self, x: u32, y: u32) -> u8 {
            let m = self.sps.log2_min_cb;
            self.depth[(y >> m) as usize * self.stride + (x >> m) as usize]
        }

        fn quadtree(&mut self, x0: u32, y0: u32, log2: u32, depth: u8) {
            let size = 1u32 << log2;
            let inside = x0 + size <= self.sps.width && y0 + size <= self.sps.height;
            let split = if inside && log2 > self.sps.log2_min_cb {
                let l = usize::from(x0 > 0 && self.depth_at(x0 - 1, y0) > depth);
                let a = usize::from(y0 > 0 && self.depth_at(x0, y0 - 1) > depth);
                self.cabac.decision(&mut self.split[l + a], 0);
                false
            } else {
                log2 > self.sps.log2_min_cb
            };
            if split {
                let half = size / 2;
                for (dx, dy) in [(0, 0), (half, 0), (0, half), (half, half)] {
                    let (x, y) = (x0 + dx, y0 + dy);
                    if x < self.sps.width && y < self.sps.height {
                        self.quadtree(x, y, log2 - 1, depth + 1);
                    }
                }
                return;
            }
            // coding_unit: cu_skip_flag 1; with one merge candidate no
            // merge_idx follows.
            let m = self.sps.log2_min_cb;
            let blocks = (size >> m) as usize;
            let (bx, by) = ((x0 >> m) as usize, (y0 >> m) as usize);
            for row in by..by + blocks {
                let start = row * self.stride + bx;
                self.depth[start..start + blocks].fill(depth);
            }
            let ctx = usize::from(x0 > 0) + usize::from(y0 > 0);
            self.cabac.decision(&mut self.skip[ctx], 1);
        }
    }
    let qp = 26;
    let stride = (sps.width >> sps.log2_min_cb) as usize;
    let rows = (sps.height >> sps.log2_min_cb) as usize;
    let mut c = Coder {
        sps,
        cabac: Cabac::new(w),
        split: SPLIT_CU_FLAG.map(|v| Ctx::init(v, qp)),
        skip: CU_SKIP_FLAG.map(|v| Ctx::init(v, qp)),
        depth: vec![0; stride * rows],
        stride,
    };
    let ctb = 1u32 << sps.log2_ctb;
    let (cols, ctb_rows) = (sps.width.div_ceil(ctb), sps.height.div_ceil(ctb));
    for cy in 0..ctb_rows {
        for cx in 0..cols {
            c.quadtree(cx * ctb, cy * ctb, sps.log2_ctb, 0);
            let last = cy + 1 == ctb_rows && cx + 1 == cols;
            // end_of_slice_segment_flag; the flush after the last one
            // writes the rbsp_stop_one_bit.
            c.cabac.terminate(u8::from(last));
        }
    }
    let mut w = c.cabac.w;
    w.align_zero();
    w
}

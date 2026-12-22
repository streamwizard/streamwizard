// Pure: the blocky decoration on the Minecraft challenge pages. Seeded, so
// the same challenge always gets the same pattern and server and client agree.

/** A small, stable 32-bit PRNG (mulberry32) from a string seed. */
export function seededRandom(seed: string): () => number {
  let state = 0;
  for (const char of seed) state = (Math.imul(state, 31) + char.charCodeAt(0)) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Column heights for a stepped skyline, each between 1 and `max`. Neighbours
 * differ by at most one block, so it reads as terrain rather than noise.
 */
export function terrainHeights(seed: string, columns: number, max: number): number[] {
  const random = seededRandom(seed);
  const heights: number[] = [];
  let height = Math.ceil(max / 2);
  for (let i = 0; i < columns; i++) {
    const roll = random();
    if (roll < 0.3) height -= 1;
    else if (roll > 0.7) height += 1;
    height = Math.min(max, Math.max(1, height));
    heights.push(height);
  }
  return heights;
}

export interface LitBlock {
  x: number;
  y: number;
  /** 1 (faint) to 3 (bright). */
  shade: 1 | 2 | 3;
}

/** `count` distinct cells of a cols x rows grid, each with a shade. */
export function litBlocks(seed: string, cols: number, rows: number, count: number): LitBlock[] {
  const random = seededRandom(seed);
  const total = cols * rows;
  const wanted = Math.min(count, total);
  const taken = new Set<number>();
  const blocks: LitBlock[] = [];
  while (blocks.length < wanted) {
    const cell = Math.floor(random() * total);
    if (taken.has(cell)) continue;
    taken.add(cell);
    blocks.push({
      x: cell % cols,
      y: Math.floor(cell / cols),
      shade: (1 + Math.floor(random() * 3)) as LitBlock["shade"],
    });
  }
  return blocks;
}

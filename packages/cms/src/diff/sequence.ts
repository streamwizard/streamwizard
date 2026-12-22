// Lining up two lists: which items stayed, which came and went, and which
// moved. Plain keys and indexes, so blocks, words and guide sections share it.

/** Item `a` of the old list is item `b` of the new one. */
export type Pair = [a: number, b: number];

export type Step =
  | { kind: "removed"; a: number }
  | { kind: "added"; b: number }
  /** `moved`: how many places down (or up, when negative) it went. 0 when it kept its order. */
  | { kind: "kept"; a: number; b: number; moved: number };

/** Up to this many comparisons a full table is quick (about 10 ms). Longer stretches are split up first. */
const MAX_CELLS = 2_000_000;

/** The indexes of the longest run of rising values. */
function longestRising(values: number[]): number[] {
  const tails: number[] = [];
  const previous: number[] = [];
  values.forEach((value, index) => {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (values[tails[middle]!]! < value) low = middle + 1;
      else high = middle;
    }
    previous[index] = low > 0 ? tails[low - 1]! : -1;
    tails[low] = index;
  });
  const run: number[] = [];
  for (let index = tails.at(-1) ?? -1; index >= 0; index = previous[index]!) run.push(index);
  return run.reverse();
}

/** Longest common subsequence of two stretches, by table. */
function alignByTable(a: number[], b: number[], a0: number, a1: number, b0: number, b1: number, out: Pair[]): void {
  const rows = a1 - a0;
  const width = b1 - b0 + 1;
  const table = new Uint16Array((rows + 1) * width);
  for (let i = rows - 1; i >= 0; i--)
    for (let j = width - 2; j >= 0; j--)
      table[i * width + j] =
        a[a0 + i] === b[b0 + j]
          ? table[(i + 1) * width + j + 1]! + 1
          : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
  let i = 0;
  let j = 0;
  while (i < rows && j < width - 1) {
    if (a[a0 + i] === b[b0 + j]) out.push([a0 + i++, b0 + j++]);
    else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) i++;
    else j++;
  }
}

/** Items that occur once on both sides, in order: safe places to cut a long stretch in two. */
function anchors(a: number[], b: number[], a0: number, a1: number, b0: number, b1: number): Pair[] {
  const once = (list: number[], from: number, to: number) => {
    const at = new Map<number, number>();
    for (let i = from; i < to; i++) at.set(list[i]!, at.has(list[i]!) ? -1 : i);
    return at;
  };
  const inB = once(b, b0, b1);
  const pairs: Pair[] = [];
  for (const [key, index] of once(a, a0, a1)) {
    const other = inB.get(key);
    if (index >= 0 && other !== undefined && other >= 0) pairs.push([index, other]);
  }
  pairs.sort((x, y) => x[0] - y[0]);
  return longestRising(pairs.map((pair) => pair[1])).map((index) => pairs[index]!);
}

function alignStretch(a: number[], b: number[], a0: number, a1: number, b0: number, b1: number, out: Pair[]): void {
  while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) out.push([a0++, b0++]);
  let tail = 0;
  while (a0 < a1 - tail && b0 < b1 - tail && a[a1 - 1 - tail] === b[b1 - 1 - tail]) tail++;
  const aEnd = a1 - tail;
  const bEnd = b1 - tail;
  if (a0 < aEnd && b0 < bEnd) {
    if ((aEnd - a0) * (bEnd - b0) <= MAX_CELLS) alignByTable(a, b, a0, aEnd, b0, bEnd, out);
    else {
      const cuts = anchors(a, b, a0, aEnd, b0, bEnd);
      let from: Pair = [a0, b0];
      for (const cut of cuts) {
        alignStretch(a, b, from[0], cut[0], from[1], cut[1], out);
        out.push(cut);
        from = [cut[0] + 1, cut[1] + 1];
      }
      // Without a single cut nothing here lines up: the whole stretch was replaced.
      if (cuts.length > 0) alignStretch(a, b, from[0], aEnd, from[1], bEnd, out);
    }
  }
  for (let k = tail; k > 0; k--) out.push([a1 - k, b1 - k]);
}

/** Pairs up equal items without changing their order. A small edit in a long list is cheap. */
export function align(a: string[], b: string[]): Pair[] {
  const ids = new Map<string, number>();
  const intern = (key: string) => {
    let id = ids.get(key);
    if (id === undefined) ids.set(key, (id = ids.size));
    return id;
  };
  const out: Pair[] = [];
  alignStretch(a.map(intern), b.map(intern), 0, a.length, 0, b.length, out);
  return out;
}

/** The pairs that kept their order. The others moved. */
export function inOrder(pairs: Pair[]): Pair[] {
  const sorted = [...pairs].sort((x, y) => x[0] - y[0]);
  return longestRising(sorted.map((pair) => pair[1])).map((index) => sorted[index]!);
}

/** How many sorted values are below `value`. */
function countBelow(sorted: number[], value: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sorted[middle]! < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Both lists as one, in the new order, with what's gone where it used to be. */
export function toSteps(aCount: number, bCount: number, pairs: Pair[]): Step[] {
  const kept = inOrder(pairs);
  const keptA = kept.map((pair) => pair[0]);
  const keptB = kept.map((pair) => pair[1]);
  const fromA = new Set(pairs.map((pair) => pair[0]));
  const fromB = new Map(pairs.map((pair) => [pair[1], pair[0]]));
  const steps: Step[] = [];
  let nextA = 0;
  const removedUpTo = (end: number) => {
    for (; nextA < end; nextA++) if (!fromA.has(nextA)) steps.push({ kind: "removed", a: nextA });
  };
  let nextKept = 0;
  for (let b = 0; b < bCount; b++) {
    const a = fromB.get(b);
    if (a !== undefined && b === keptB[nextKept]) {
      removedUpTo(a);
      nextKept++;
      steps.push({ kind: "kept", a, b, moved: 0 });
    } else if (a !== undefined) {
      // The items that kept their order, before it now and before it then.
      steps.push({ kind: "kept", a, b, moved: countBelow(keptB, b) - countBelow(keptA, a) });
    } else {
      removedUpTo(keptA[nextKept] ?? aCount);
      steps.push({ kind: "added", b });
    }
  }
  removedUpTo(aCount);
  return steps;
}

/** Lines up two lists whose items have their own id. */
export function diffIds(before: string[], after: string[]): Step[] {
  // A list a person typed can hold the same item twice: each one is used once, in order.
  const at = new Map<string, number[]>();
  before.forEach((id, index) => {
    const places = at.get(id);
    if (places) places.push(index);
    else at.set(id, [index]);
  });
  const pairs = after.flatMap((id, b): Pair[] => {
    const a = at.get(id)?.shift();
    return a === undefined ? [] : [[a, b]];
  });
  return toSteps(before.length, after.length, pairs);
}

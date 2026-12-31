export function utcDate(d: Date = new Date()): string {
  return d.toISOString().slice(0, 10);
}

// Splits [start, end) into per-UTC-day second counts, so a call that crosses
// midnight credits each day with the time actually spent on it.
export function splitByUtcDay(start: Date, end: Date): { date: string; seconds: number }[] {
  const chunks: { date: string; seconds: number }[] = [];
  let cursor = start.getTime();
  const endMs = end.getTime();

  while (cursor < endMs) {
    const day = new Date(cursor);
    const nextMidnight = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + 1);
    const chunkEnd = Math.min(nextMidnight, endMs);
    const seconds = Math.floor(chunkEnd / 1000) - Math.floor(cursor / 1000);
    if (seconds > 0) chunks.push({ date: utcDate(day), seconds });
    cursor = chunkEnd;
  }

  return chunks;
}

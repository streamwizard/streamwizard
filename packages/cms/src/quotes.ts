/** For looking something up: "don't" also finds "don’t", and the other way around. Every character keeps its place. */
export function straightQuotes(text: string): string {
  return text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
}

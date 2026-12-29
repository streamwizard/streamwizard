/** "Anna, Ben and Chris". With more names than fit in `max` characters: "Anna, Ben and 12 more". */
export function nameList(names: readonly string[], max = 200): string {
  for (let shown = names.length; shown > 0; shown--) {
    const parts = names.slice(0, shown);
    if (shown < names.length) parts.push(`${names.length - shown} more`);
    const last = parts.pop() ?? "";
    const text = parts.length > 0 ? `${parts.join(", ")} and ${last}` : last;
    if (text.length <= max) return text;
  }
  return names.length > 0 ? `${names.length} people` : "";
}

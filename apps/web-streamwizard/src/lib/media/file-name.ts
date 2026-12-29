/**
 * The file's name at the end of a media link, for a label. A link can be typed
 * or imported, so one with a stray `%`, which can't be decoded, shows as it is.
 */
export function fileNameOf(url: string): string {
  const name = url.split("/").pop() ?? url;
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

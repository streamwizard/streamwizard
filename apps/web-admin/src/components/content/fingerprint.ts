/** SHA-256 of a file in hex, or null when this browser can't work it out: then the file only isn't recognised later. */
export async function fingerprintOf(file: File): Promise<string | null> {
  try {
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
    return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

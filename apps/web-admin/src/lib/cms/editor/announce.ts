// Tells screen readers what a key just did, when nothing they'd notice by
// themselves did: the focus stays in the text while a block moves around it.

let region: HTMLElement | null = null;

/** Reads `message` out after what is being said now. Nothing shows on the screen. */
export function announce(message: string) {
  if (!region?.isConnected) {
    region = document.createElement("div");
    region.setAttribute("role", "status");
    region.className = "sr-only";
    document.body.append(region);
  }
  const spoken = region;
  // The same words twice are only read twice when they were gone in between,
  // and a region that is new has to be on the page before its words are.
  spoken.textContent = "";
  setTimeout(() => {
    spoken.textContent = message;
  }, 50);
}

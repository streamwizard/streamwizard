/**
 * How far an arrow key moves the selected widgets, or null when it isn't one
 * for the canvas. A slider or a row of tabs with the focus uses the arrows
 * itself and marks the key as handled (preventDefault).
 */
export function arrowNudge(e: Pick<KeyboardEvent, "key" | "shiftKey" | "defaultPrevented">): { dx: number; dy: number } | null {
  if (e.defaultPrevented) return null;
  const step = e.shiftKey ? 10 : 1;
  switch (e.key) {
    case "ArrowLeft":
      return { dx: -step, dy: 0 };
    case "ArrowRight":
      return { dx: step, dy: 0 };
    case "ArrowUp":
      return { dx: 0, dy: -step };
    case "ArrowDown":
      return { dx: 0, dy: step };
    default:
      return null;
  }
}

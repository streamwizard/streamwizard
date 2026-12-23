// A plan's end is a moment, but the plan dialogs pick a day. Both directions
// use the browser's time zone, the same one LocalTime shows the end in, so a
// plan that ends "Dec 23" works until that day is over.

/** The last moment of a picked day ("2026-12-23"), or null for no end. */
export function endOfPickedDay(day: string): string | null {
  return day ? new Date(`${day}T23:59:59.999`).toISOString() : null;
}

/** The day a plan ends, as a date input wants it. "" for no end. */
export function planEndDay(iso: string | null): string {
  if (!iso) return "";
  const end = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${end.getFullYear()}-${pad(end.getMonth() + 1)}-${pad(end.getDate())}`;
}

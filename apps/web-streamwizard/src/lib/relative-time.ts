/** "3 minutes ago", give or take; "earlier" without a time. */
export function relativeTime(iso: string | null): string {
  if (!iso) return "earlier";
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "earlier";

  const minutes = Math.round((Date.now() - then) / 60_000);
  if (minutes < 1) return "less than a minute ago";
  if (minutes === 1) return "a minute ago";
  if (minutes < 60) return `${minutes} minutes ago`;

  const hours = Math.round(minutes / 60);
  if (hours === 1) return "an hour ago";
  if (hours < 24) return `${hours} hours ago`;

  const days = Math.round(hours / 24);
  return days === 1 ? "a day ago" : `${days} days ago`;
}

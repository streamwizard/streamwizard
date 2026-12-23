import { productArea } from "@/lib/tracking/product-area";
import { trackAction } from "@/lib/tracking/track-action";

let reported = "";

/**
 * Tells the server that this account opened the dashboard, once a day (UTC)
 * per page load. The server counts each account once a day, whatever its tabs
 * and devices report.
 */
export function reportVisit(userId: string, pathname: string, now = new Date()): void {
  const visit = `${userId} ${now.toISOString().slice(0, 10)}`;
  if (visit === reported) return;
  reported = visit;
  trackAction("account_active", { area: productArea(pathname), days_since_last_visit: null });
}

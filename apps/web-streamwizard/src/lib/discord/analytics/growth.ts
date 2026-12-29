import { count, type DayPoint, type Totals } from "./numbers";

const members = (amount: number): string => `${count(amount)} ${amount === 1 ? "member" : "members"}`;

/** What came and went, in one sentence. */
export function growthSentence({ joins, leaves }: Pick<Totals, "joins" | "leaves">): string {
  if (joins === 0 && leaves === 0) return "Nobody joined or left in this time.";
  const more = joins - leaves;
  const details = `${count(joins)} joined and ${count(leaves)} left.`;
  if (more === 0) return `As many people joined as left: ${count(joins)}.`;
  return more > 0 ? `Your server grew by ${members(more)}: ${details}` : `Your server lost ${members(-more)}: ${details}`;
}

/** Who left soon after joining: they didn't find what they came for. Null when there is nothing to say. */
export function leftEarlySentence({ leaves, left_early }: Pick<Totals, "leaves" | "left_early">): string | null {
  if (leaves === 0) return null;
  if (left_early === 0) return "Nobody who left had just joined.";
  if (left_early === leaves) return leaves === 1 ? "They had joined less than a week before." : "All of them had joined less than a week before.";
  return `${count(left_early)} of the ${count(leaves)} who left had joined less than a week before.`;
}

/** One bar of who joined and left: a day, or a week when there are many days. */
export interface JoinsPoint {
  from: string;
  to: string;
  joins: number;
  leaves: number;
}

/** With more days than this the bars get too thin to point at. */
const MOST_DAYS = 45;

/** Weeks count back from the last day, so the newest one is whole. */
export function joinsPoints(points: readonly DayPoint[]): JoinsPoint[] {
  const size = points.length > MOST_DAYS ? 7 : 1;
  const parts: JoinsPoint[] = [];
  for (let end = points.length; end > 0; end -= size) {
    const days = points.slice(Math.max(0, end - size), end);
    const sum = (key: "joins" | "leaves") => days.reduce((total, day) => total + day[key], 0);
    parts.unshift({ from: days[0]!.day, to: days.at(-1)!.day, joins: sum("joins"), leaves: sum("leaves") });
  }
  return parts;
}

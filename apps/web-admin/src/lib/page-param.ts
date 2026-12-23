/** The `?page=` of a list, from 1. Anything else is the first page. */
export function pageParam(value: string | string[] | undefined): number {
  return typeof value === "string" && /^[1-9]\d{0,4}$/.test(value) ? Number(value) : 1;
}

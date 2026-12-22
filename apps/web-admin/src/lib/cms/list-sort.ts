// Pure: how the posts list is ordered. A search puts the best match first
// unless another order is picked; without a search there is nothing to match.

const SORT_LABELS = {
  relevance: "Best match",
  updated: "Last edited",
  published: "Newest published",
  title: "Title",
} as const;

export type ListSort = keyof typeof SORT_LABELS;

export function defaultListSort(searching: boolean): ListSort {
  return searching ? "relevance" : "updated";
}

/** The orders to choose from, the default first. */
export function listSortOptions(searching: boolean): { value: ListSort; label: string }[] {
  return (Object.keys(SORT_LABELS) as ListSort[])
    .filter((sort) => searching || sort !== "relevance")
    .map((sort) => ({ value: sort, label: SORT_LABELS[sort] }));
}

/** The order in the address, or the default when it has none that fits. */
export function readListSort(value: string | undefined, searching: boolean): ListSort {
  return listSortOptions(searching).find((option) => option.value === value)?.value ?? defaultListSort(searching);
}

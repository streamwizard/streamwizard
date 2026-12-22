// Pure: the quick views above the posts list. Each is a plain address with
// filters in it, so it can be bookmarked and narrowed further.

/** The filters the list's address can hold, by their name there. */
export type ListParams = Partial<Record<"type" | "status" | "review" | "author" | "category" | "trash", string>>;

interface ListView {
  label: string;
  href: string;
  active: boolean;
}

const PARAM_NAMES = ["type", "status", "review", "author", "category", "trash"] as const;

/**
 * The views, with the one these filters are marked. A search or another order
 * stays inside a view, another filter leaves it, except in the trash.
 * "My drafts" are the drafts with the admin's own author profile on them, so
 * someone without a profile doesn't get that view.
 */
export function listViews(current: ListParams, myAuthorId: string | null): ListView[] {
  const views: { label: string; params: ListParams }[] = [
    { label: "All", params: {} },
    ...(myAuthorId ? [{ label: "My drafts", params: { status: "draft", author: myAuthorId } }] : []),
    { label: "Needs review", params: { review: "requested" } },
    { label: "Scheduled", params: { status: "scheduled" } },
    { label: "Changed since publish", params: { status: "changed" } },
    { label: "Trash", params: { trash: "1" } },
  ];
  return views.map(({ label, params }) => {
    const query = new URLSearchParams(params).toString();
    return {
      label,
      href: query ? `/content?${query}` : "/content",
      active: current.trash ? !!params.trash : PARAM_NAMES.every((name) => current[name] === params[name]),
    };
  });
}

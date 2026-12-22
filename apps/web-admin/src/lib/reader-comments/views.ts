// The lists on the Reader comments page. Pure.

export const READER_COMMENT_VIEWS = ["waiting", "reported", "visible", "hidden", "blocked"] as const;
export type ReaderCommentView = (typeof READER_COMMENT_VIEWS)[number];

export const VIEW_LABELS: Record<ReaderCommentView, string> = {
  waiting: "Waiting",
  reported: "Reported",
  visible: "Showing",
  hidden: "Hidden",
  blocked: "Blocked readers",
};

/** What the page says when a list is empty. */
export const EMPTY_VIEWS: Record<ReaderCommentView, { title: string; description: string }> = {
  waiting: {
    title: "Nothing is waiting",
    description: "A reader's first comment shows up here. Turn comments on for a post in its editor, under Details.",
  },
  reported: { title: "No open reports", description: "Comments readers report show up here. They stay on the site until you decide." },
  visible: { title: "No comments on the site", description: "Approved comments show up here." },
  hidden: { title: "Nothing is hidden", description: "Comments you hide show up here. You can bring them back." },
  blocked: { title: "Nobody is blocked", description: "Block someone from one of their comments." },
};

/** The view and page of a URL. Anything else is the first page of what waits. */
export function readerCommentsPlace(params: { view?: string | string[]; page?: string | string[] }): {
  view: ReaderCommentView;
  page: number;
} {
  const view = READER_COMMENT_VIEWS.find((known) => known === params.view) ?? "waiting";
  const page = typeof params.page === "string" && /^[1-9]\d{0,4}$/.test(params.page) ? Number(params.page) : 1;
  return { view, page };
}

export function readerCommentsHref(view: ReaderCommentView, page = 1): string {
  const query = new URLSearchParams();
  if (view !== "waiting") query.set("view", view);
  if (page > 1) query.set("page", String(page));
  return query.size > 0 ? `/content/reader-comments?${query}` : "/content/reader-comments";
}

import { spyOn } from "bun:test";
import * as comments from "@/actions/cms/comments";
import * as links from "@/actions/cms/links";
import * as slugs from "@/actions/cms/slug";

/**
 * What the whole editor asks the server by itself, answered with nothing found.
 * Without it the real actions run, against the fake database of whichever test
 * file ran before. mock.restore() takes it away again.
 */
export function stubEditorLookups() {
  spyOn(comments, "listContentCommentsAction").mockImplementation(async () => ({ error: null, comments: [] }));
  spyOn(links, "linkedFromAction").mockImplementation(async () => ({ error: null, linked: { live: false, posts: [], pinned: [] } }));
  spyOn(links, "checkLinksAction").mockImplementation(async () => ({ error: null, targets: null }));
  spyOn(slugs, "checkSlugAction").mockImplementation(async () => ({ error: null, use: null }));
}

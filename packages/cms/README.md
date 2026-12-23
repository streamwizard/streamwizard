# @repo/cms

Shared rules for blog posts, guides and Minecraft challenges, used by web-admin (editing, publishing)
and web-streamwizard (rendering). Everything in `@repo/cms` itself is pure; the
few files that read the database take a service-role client as an argument and
have their own entry point.

- `CONTENT_TYPES` in `src/content-types.ts`: every kind of post, with its path, names,
  schema.org type and what it has (sections, challenge blocks, reader comments).
  See [Adding a content type](#adding-a-content-type). Client code that needs only
  the list imports `@repo/cms/content-types`.
- `asContentType`: a `type` from the database. Throws on one that isn't in the list.
  `withKnownType` is for lists of posts: it leaves such a row out and hands the
  error to the caller, for Sentry.
- `sanitizeDoc`: the only way a Tiptap JSON body reaches the database. Keeps the
  nodes, marks and attributes the public renderer draws; drops the rest and
  reports what it dropped. Links are limited to http(s), mailto and site links.
- `normaliseHref`: what someone types in a link field, as an address one of those
  links can have.
- `parseEmbedUrl`: YouTube and Twitch URLs to `{ provider, id }`. Embeds never
  store a URL or iframe markup. `embedSrc` builds the iframe URL back.
- `extractText`, `readingStats`: plain text for search, word count, reading
  time (225 wpm, code at half weight, 12 s per image, at least 1 min).
- `straightQuotes` from `@repo/cms/quotes`: for searching, where a curly and a straight quote are the same.
- `pageOutline` (and `extractToc`, `AnchorRegistry` under it): every heading of
  a page, body and guide sections together, with page-unique anchors. The
  editor stores it and the renderer calls it again, so TOC links and heading
  ids always match.
- `stampAnchors` / `stampShownAnchors`: write those anchors into the content, so
  a link stays put whatever is added, renamed or moved around it.
- `checkAccessibility`: alt text, heading outline, link text, table headers.
  Errors block publishing, warnings only show in the editor. `needsAltText` is its
  rule for one image, for the media library and the cover.
- `slugify`, `isValidSlug`; `contentPath`, `contentIndexPath`, `authorPath`,
  `categoryPath` for public URLs (`/blog/…`, `/guides/…`, `/authors/…`, `/categories/…`).
- `parseSocialLinks`: an author's links as typed, checked per platform.
  `profileLinks`: the stored ones the site may link to.
- `docLinks`, `linkAddress`: the links in a body, and which post an address belongs
  to. `checkAccessibility` reads the same links.
- `withPostIds`, `withPostPaths`, `withoutNewPostIds`, `withKnownPostIds`: the id of
  the post in a link to one of ours. It decides where the link goes, the stored
  address is what is left when that post isn't live. `fillPostIds` from
  `@repo/cms/publish/fill-post-ids` looks them up for a save, server only.
  Compare two versions with `withoutNewPostIds`, or an id alone looks like an edit.
- The publish checks: `publishReadiness` from `@repo/cms/publish/readiness` says
  what blocks a post and what is only worth fixing, from a draft and what was
  looked up for it. Its parts (`link-check`, `slug-use`, `too-long`, `tone`) are
  next to it. Every problem has a `code` and a `place` (`@repo/cms/publish/place`):
  the field, section or block to fix. `checkRow` from `@repo/cms/publish/check-row` runs the same checks
  on a stored post and does the lookups, server only. web-admin calls it for
  "Publish" and "Schedule", rest-api right before a scheduled post or a planned update goes live. A
  check that needs something new to look up gets it there, so every caller has it.
  `checkPosts` next to it does many posts in the same few lookups, for the content
  calendar; `checkRow` is that for one post.
- `placesIn` and `blockPlace` from `@repo/cms/publish/post-place`: where each block of a
  text is and what it starts with, for the editor and its preview. `findPlace` from
  `@repo/cms/publish/find-place` finds one again after the text changed, or says it can't.
- `scheduleFailureReason`: why a scheduled post didn't go live, in words for the
  editor's banner and the Discord message.
- `markdownToDoc` from `@repo/cms/markdown/markdown-doc`: Markdown as a document, read
  the way the editor reads a paste (`markdownToHtml`, then `cleanPastedHtml`).
- `readAgentText` from `@repo/cms/agent/agent-text`: text an AI agent sends, Markdown
  or our own format, with a list of what is wrong instead of leaving it out.
- `proposedText` from `@repo/cms/agent/proposed-text`: the parts of a post an agent can
  propose a change to, as they are stored.
- The draft itself: `ContentDraft` and `LIMITS` from
  `@repo/cms/draft/content-draft`, `DRAFT_FIELDS` (each field's name, tab and
  limit) from `@repo/cms/draft/fields`, `draftFromRow` from `@repo/cms/draft/draft-row`,
  `deriveDraft` (what the database stores of it) from `@repo/cms/draft/derive-draft`.
- `focusPointOf`, `objectPosition` from `@repo/cms/focus-point`: the part of an image that
  stays in view where it is cropped, as a CSS `object-position`. Everything that
  crops a CMS image uses it.
- `PINNED_GUIDES`, `pinnedPlaces`: guides that pages in code and the docs link to
  by hand. Add a guide there when you link to one, so web-admin can mention it
  before someone takes the guide down; a test compares the list with the docs.
- `transition`, `allowedActions`: the publishing state machine. Scheduling a live
  post plans an update to it: the post stays `published`.
- `scheduleFailureReason`: why a scheduled post didn't go live, in words, from the
  code the database stored.
- `cmsTags`, `isCmsTag`, `tagsForChange`: cache tags for the public site and
  which ones a change refreshes.
- Preview links: `PREVIEW_DURATIONS_HOURS`, `isPreviewToken`, `previewState`,
  `redactPreviewPaths` from `@repo/cms`; creating and hashing tokens
  (node:crypto) from `@repo/cms/preview-token`, server only.
- Keys for AI agents: `AGENT_KEY_DAYS`, `agentKeyStart` from
  `@repo/cms/agent/key-rules`; making, reading and hashing one (node:crypto) from
  `@repo/cms/agent/key`, server only. `@repo/sentry` masks them by their prefix.
- Comparing two versions: `diffDocs` from `@repo/cms/diff/diff-docs` (what
  changed, block by block), `changeNotes` and `blockName` from
  `@repo/cms/diff/describe` (the same in words), `blockPaths` from
  `@repo/cms/diff/blocks` (where each block is in the document). Only web-admin needs it, so it
  isn't in `@repo/cms`. A new block, mark or attribute needs a name in
  `diff/attributes.ts` and a value in `__fixtures__/every-block.ts`; a test
  fails until it has both.

## Adding a content type

Add it to `CONTENT_TYPES` and run the type check and the tests in every app. They
name the places that need a decision: labels, icons, cards, the index page's
copy, related posts, the log channel's wording, the site's routes. Ask what a
type has (`CONTENT_TYPES[type].hasSections`), not which one it is. What differs
in one place only goes in a `Record<ContentType, …>` there, never in an `else`.

- `@repo/supabase`, `@repo/types` and `@repo/posthog` can't import this package, so
  they repeat the names. The type check fails where the two meet.
- The database checks the type itself. `content-types.test.ts` reads the migrations
  and fails until one accepts the new type.

Nothing fails for these, because leaving a type out is a fine answer:

- The site's menus, footer and `llms.txt` (`contentLinks` in web-streamwizard).
- Starting points for a new post: without one of its own a type only has "Blank"
  (`lib/cms/editor/templates.ts` in web-admin).
- Whether AI agents may make one (`newDraftSchema` in rest-api). They can't until
  it is added there.

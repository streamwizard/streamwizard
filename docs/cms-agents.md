# Connect an AI agent to the CMS

An agent such as Claude can prepare blog posts and guides for you. It reads what is there, writes a draft and hands it over. A person reads it, changes it and decides whether it goes live.

The CMS never calls an AI model. Your agent calls the CMS, with a key you made.

## Make a key

1. In the admin, open **Content > AI agents** and click **New key**.
2. Give it a name you'll recognise. It shows up in the history of everything the agent makes, next to your own.
3. Pick how long it works: 7, 30 or 90 days.
4. Copy the key. You see it once.

Keep the key where your agent keeps its secrets, never in a prompt, a repo or a chat. Every key starts with `swcms_`, so a leaked one is easy to search for. Lost it, or did it leak? Turn it off on the same page and make a new one. That works right away, for your own keys and for those of other admins.

A key also stops working when its time is up, and when you're not an admin anymore.

## What an agent can and can't do

| It can | It can't |
|--------|----------|
| List and read posts, also the live ones | Publish, schedule or unpublish |
| Have a text checked without storing it | Change or delete a post |
| Add a draft, which starts as "Waiting for a read" | Choose who can see a post, its author, cover, category or tags |

There is no setting that changes this. The database refuses it too: agents write with a database role of their own that has no right to do any of it.

## Requests

Every address below comes after the address of our API. Send the key in a header, and text as JSON:

```sh
curl "$API/api/cms-drafts" -H "Authorization: Bearer $CMS_AGENT_KEY"
```

| Endpoint | What it does | Counts as a write |
|----------|--------------|-------------------|
| `GET /api/cms-drafts` | List posts, 50 per page, last changed first | |
| `GET /api/cms-drafts/:id` | Read the text of one post | |
| `POST /api/cms-drafts/check` | Check a text and store nothing | |
| `POST /api/cms-drafts` | Add a draft | yes |

**Limits, per key:** 60 writes in any hour, 120 requests a minute, 512 kB per request. Over a limit you get a `429`, and `Retry-After` says how many seconds to wait.

### List posts

Filters: `type` (`blog`, `guide`, `challenge`), `status` (`draft`, `scheduled`, `published`, `archived`) and `page`.

```sh
curl "$API/api/cms-drafts?type=guide&status=published" -H "Authorization: Bearer $CMS_AGENT_KEY"
```

```json
{
  "drafts": [
    {
      "id": "5f0c1c1e-0000-4000-8000-000000000001",
      "type": "guide",
      "status": "published",
      "reviewState": "none",
      "title": "Set up OBS",
      "slug": "set-up-obs",
      "onSite": true,
      "updatedAt": "2026-12-22T10:00:00+00:00"
    }
  ],
  "page": 1,
  "total": 1
}
```

### Read a post

```sh
curl "$API/api/cms-drafts/5f0c1c1e-0000-4000-8000-000000000001" -H "Authorization: Bearer $CMS_AGENT_KEY"
```

You get the working copy, which can be newer than what is on the site: `title`, `slug`, `excerpt`, `summary`, `seoTitle`, `seoDescription`, `body` and, for a guide, `sections`, `difficulty`, `estimatedMinutes` and `prerequisites`. Bodies come in our own format (see below). `contentVersion` goes up with every change to the text.

### Check a text

Send the same as for a new draft.

```sh
curl "$API/api/cms-drafts/check" -H "Authorization: Bearer $CMS_AGENT_KEY" -H "Content-Type: application/json" \
  -d '{"type": "blog", "title": "OBS 32 is out", "body": "A seamless update."}'
```

```json
{
  "problems": [],
  "checks": [
    { "severity": "error", "message": "Pick a cover image." },
    { "severity": "warning", "message": "“seamless” reads like marketing filler. Say what it does instead." }
  ]
}
```

- `problems` have to be fixed before the text can be stored.
- `checks` are the ones every post gets before it goes live, tone of voice included. An `error` blocks publishing. Some of them only a person can solve, like the author and the cover.

### Add a draft

```sh
curl "$API/api/cms-drafts" -H "Authorization: Bearer $CMS_AGENT_KEY" -H "Content-Type: application/json" -d @- <<'JSON'
{
  "type": "guide",
  "title": "Record your stream in OBS",
  "excerpt": "Keep a copy of every stream on your own disk, in better quality than the VOD.",
  "summary": "Open Settings, then Output, pick a recording path and click Start Recording.",
  "body": "You need OBS 30 or newer.",
  "sections": [
    { "title": "Pick a folder", "body": "1. Open **Settings**.\n2. Click **Output**." },
    { "title": "Start recording", "body": "Click **Start Recording**." }
  ],
  "difficulty": "beginner",
  "estimatedMinutes": 5,
  "prerequisites": ["OBS on your PC"]
}
JSON
```

```json
{ "id": "5f0c1c1e-0000-4000-8000-000000000002", "status": "draft", "reviewState": "requested" }
```

Needed: `type` (`blog` or `guide`), `title` and `body`. For a guide, `body` is the introduction above the first section. `slug` is made from the title when you leave it out. `sections`, `difficulty`, `estimatedMinutes` and `prerequisites` are for guides only. Challenges are made in the admin.

A field that isn't in this guide is refused by name, so an agent that tries to set a status or a date hears that it can't.

## Text

A body is either Markdown or our own format.

**Markdown** is a string: headings, bold, italic, strikethrough, code, links, lists, quotes, tables, code blocks and dividers. Headings move to the levels a page has, since the title is the only H1. Up to 100,000 characters per body, and 5,000 per paragraph.

**Our own format** is the JSON the editor stores, as you get it when you read a post: `{ "type": "doc", "content": [ … ] }`. It can also hold callouts, videos and images. An image names a file in the media library by its `assetId`, with an `alt` text.

These are refused, with a list that says what is wrong and where. Nothing is stored until they are gone:

- raw HTML (to show a tag as text, format it as code)
- links other than `https:`, `http:`, `mailto:` and addresses on the site itself
- blocks and formatting the editor doesn't have
- images in Markdown, and images that aren't in the media library
- anything over the limits a post has when it goes live, such as 200 characters for a title

```json
{
  "error": "Nothing was stored. Fix the problems and send it again.",
  "problems": [{ "where": "sections.1.body", "message": "Raw HTML isn't allowed. To show a tag as text, format it as code. Found: <b>" }]
}
```

## Answers

| Status | Means |
|--------|-------|
| `400` | A filter isn't right |
| `401` | This key doesn't work. The answer is the same for every reason |
| `404` | There is no such post, or it's in the trash |
| `413` | The request is too large |
| `422` | Something is wrong with the text: see `problems` |
| `429` | Too many requests or writes: wait for `Retry-After` |
| `503` | This post can't be read right now. Try again in a few minutes |

## Tell your agent how we write

Give it `docs/tone_of_voice.md` as well. The check catches a few words and signs, not the tone.

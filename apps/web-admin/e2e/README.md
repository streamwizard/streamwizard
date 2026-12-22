# CMS browser tests

These write, save and publish posts in a real browser: this app, the public site and, for scheduled posts, rest-api, on a local Supabase stack. They are for what unit tests don't see, the timing between the editor, the server and the database.

## Run them

You need Docker and the [Supabase CLI](https://supabase.com/docs/guides/local-development). In the main folder, run `supabase start`. Then, in `apps/web-admin`:

```bash
bunx playwright install chromium   # once
bun run e2e:build --deploy         # after every change to an app
bun run e2e                        # all of them
bun run e2e --grep @pr             # what a PR runs
bun run e2e -g "two tabs" --headed # one of them, to watch it
```

The tests run built apps, because the site's cache only works in a build. `--deploy` makes a second build of this app for the test that puts a new version live; leave it out if you don't run that one. `bun run e2e:build admin` builds one app again. Set `E2E_CHROMIUM` to use a browser you already have.

You don't need any keys. Every value is in [`support/env.ts`](./support/env.ts), your own `.env` files aren't used, and nothing runs against a Supabase that isn't on your computer. Each test makes its own admin and its own post, and leaves them in your local database.

## Write one

- Name the file `*.e2e.ts`, so `bun test` leaves it alone. Tag the test `@pr` if every CMS PR needs it.
- Import `test` from [`support/test.ts`](./support/test.ts). It gives you a signed-in `admin`, a `post` that is ready to publish, the `editor`, and a `reader` of the site.
- **A test also fails when something breaks on the way:** an error screen, an error nobody caught, a 500, an error in a server's log. If the test breaks it on purpose, say so with `watch.expect(/…/)`.
- **Never wait for a moment to come by itself.** Hold or fail a request with `interceptActions`, move the clock with `page.clock`, or make the server stop.
- Don't wait a fixed time, and don't make a test easier to get it green.

## In CI

`cms-e2e.yml` runs the `@pr` tests on PRs that touch the CMS, and all of them every night. A test gets one more try there, and the summary of the run names the ones that needed it. The report, with a trace of each second try, is kept for a week.

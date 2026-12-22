# docs

The help pages for streamers, on [docs.streamwizard.org](https://docs.streamwizard.org). Built with [Mintlify](https://mintlify.com).

Found a mistake? This is the easiest place for a first pull request. Every page is a text file, and you don't need any keys.

## Where to find things

| File | What it is |
|---|---|
| `*.mdx` | The pages |
| `docs.json` | The menu, colors and logo |
| `images/` | Screenshots. [Which ones we need](./images/README.md) |

Read the [tone of voice](../../docs/tone_of_voice.md) before you write. It's short.

## Run it

In this folder:

```bash
bun run dev
```

Open [localhost:3004](http://localhost:3004). Before you open a pull request, check the links:

```bash
bun run check-links
```

## Deployment

Hosting is Mintlify cloud (not self-hosted Docker like the other apps):

1. Mintlify GitHub app watches `apps/docs` on the `main` branch.
2. Custom domain `docs.streamwizard.org` is set in Mintlify settings, pointed
   via a CNAME record at the DNS provider.

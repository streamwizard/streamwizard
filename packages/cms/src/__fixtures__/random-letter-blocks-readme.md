# Minecraft, but every minute only blocks with a random letter survive

**Type:** Paper plugin · **Folder:** `plugins/random-letter-blocks`

**Download:** [releases](https://github.com/streamwizard/minecraft-challenges/releases?q=random-letter-blocks&expanded=true)

## Challenge rules

- Play normally for 1 minute.
- Then a random letter A-Z spins up. You have 10 seconds to stand on a block that starts with that letter. The sidebar lists blocks you could use.
- When the 10 seconds are up, every block in your chunk that doesn't start with the letter turns into air. From the bottom of the world to the top.
- Standing on the wrong block? You fall.
- Then you play again and it starts over. Each round the play time gets 5 seconds shorter, down to 20 seconds.

The boss bar shows the time until the next letter, then the letter and the seconds left. You get a warning at 5, 3, 2 and 1 seconds.

Block names are the English names you see in game. On the letter **O**, Oak Planks and Obsidian stay. Block of Iron is a **B**. The rule always uses English, even if your game is in another language.

Each world has its own letter every round, from its own list: the Overworld, the Nether and the End are made of very different blocks. You see the letter of the world you're in. Rare letters are off by default (in the Overworld K, Q, V and Z match 2 to 4 blocks, U and X none). Change the lists with `/challenge set letters overworld`, `nether` or `end`. `config.yml` lists how many blocks each letter has, in the game and per world.

The sidebar shows the round and how many wipes each player survived. You survive a wipe if you're still alive when the next letter shows. Deaths are in the tab list.

Ops get a welcome message with the rules the first time they join, and a line with Start, Settings and All commands buttons every time after that.

Spectators are left alone. Everyone else wipes their own chunk.

Run one challenge per server: every challenge uses `/challenge`. The scoreboard takes over the sidebar, so turn it off (`/challenge set effects scoreboard off`) if you use another scoreboard plugin.

Died? You respawn on the nearest real land, not above a wiped chunk. You lost your items, so a block in the middle of a hole wouldn't help.

## Commands

| Command | What it does |
|---|---|
| `/challenge start` | Start the challenge |
| `/challenge stop` | Stop the challenge |
| `/challenge reset game` | Back to round 1, scores at 0, full play time. Keeps the world |
| `/challenge reset world` | Delete the world and restart the server for a fresh one. Other worlds (like a lobby) are kept. Asks you to confirm |
| `/challenge skip [letter]` | Show the letter now instead of waiting for the minute. Random letter if you leave it out |
| `/challenge test [letter]` | Test: wipe now with that letter. Works without starting the challenge |
| `/challenge set [category] [setting] [value]` | Change settings, see below |
| `/challenge intro` | Show the welcome message again |
| `/challenge help` | Show all commands. `/challenge` on its own does the same |

`reset world` restarts the server. If your host has no auto restart (like `scripts/dev-server.sh`), start the server again yourself. You get a new seed only if `level-seed` in `server.properties` is empty.

All need the `challenge.admin` permission (ops have it). Press Tab at every word: each suggestion has a tooltip that says what it does.

## Settings

Change settings in game with `/challenge set <category> <setting> <value>`. It saves to `config.yml` and works right away, also mid-challenge.

```
/challenge set effects hints off
/challenge set round play-seconds 90
/challenge set letters letter-rule contains
/challenge set area always-kept bedrock,end_portal_frame
```

- `/challenge set` lists the categories. Click one.
- `/challenge set round` lists its settings, their values and what they do. Click one.
- `/challenge set round play-seconds` explains the setting and shows options to click.
- On/off settings take `on` or `off`. `hints` takes `on`, `off` or a number. Lists take commas.

You can also edit `plugins/RandomLetterBlocks/config.yml` by hand. Hand edits apply on the next `/challenge start`.

### round

| Setting | Default | What it does | `config.yml` key |
|---|---|---|---|
| `play-seconds` | `60` | Seconds of free play before the next letter | `play-seconds` |
| `letter-seconds` | `10` | Seconds to stand on a block with the letter | `letter-seconds` |
| `play-seconds-step` | `5` | Seconds less play time each round. `0` = same every round | `harder.play-seconds-step` |
| `min-play-seconds` | `20` | Shortest play time | `harder.min-play-seconds` |
| `countdown` | `10,3,2,1` | Seconds left when you get a warning | `countdown` |

### letters

| Setting | Default | What it does | `config.yml` key |
|---|---|---|---|
| `letter-rule` | `starts-with` | `starts-with`: the name starts with the letter. `contains`: the letter is anywhere in the name | `letter-rule` |
| `block-name` | `english` | `english`: name in game (Block of Iron). `id`: block id (iron_block) | `block-name` |
| `overworld` | `A` to `Z` without K, Q, U, V, X, Z | Letters to pick from in the Overworld. The rare ones are off: U and X match no block at all | `letters.overworld` |
| `nether` | `BCGLMNSTW` | Letters to pick from in the Nether. N saves Netherrack | `letters.nether` |
| `end` | `BCEO` | Letters to pick from in the End. Only E saves End Stone | `letters.end` |

### area

| Setting | Default | What it does | `config.yml` key |
|---|---|---|---|
| `chunk-radius` | `0` | `0` = your own chunk, `1` = 3x3 chunks, `2` = 5x5 | `area.chunk-radius` |
| `below` | `-1` | Blocks below your feet to wipe. `-1` = down to the bottom of the world | `area.below` |
| `above` | `-1` | Blocks above your feet to wipe. `-1` = up to the top of the world | `area.above` |
| `always-kept` | `none` | Blocks that always stay, like `bedrock,end_portal_frame` | `always-kept` |
| `keep-block-under-player` | `off` | Keep the block each player stands on | `keep-block-under-player` |

### effects

| Setting | Default | What it does | `config.yml` key |
|---|---|---|---|
| `hints` | `10` | Blocks with the letter in the sidebar while the letter is up. `off` or max `15` | `effects.hints` |
| `letter-spin` | `on` | Spin through letters before the letter shows | `effects.letter-spin` |
| `wipe-effects` | `on` | Dust and crumble sounds during the wipe | `effects.wipe-effects` |
| `scoreboard` | `on` | Sidebar with round and wipes survived, deaths in the tab list | `scoreboard` |

### performance

| Setting | Default | What it does | `config.yml` key |
|---|---|---|---|
| `blocks-per-tick` | `5000` | Blocks removed per tick. Lower it if the server lags | `blocks-per-tick` |
| `apply-physics` | `off` | Sand falls and water flows after a wipe. Off is faster | `apply-physics` |

### general

| Setting | Default | What it does | `config.yml` key |
|---|---|---|---|
| `intro` | `on` | Welcome message for ops: the rules on their first join, start buttons on every join | `intro` |

### respawn

| Setting | Default | What it does | `config.yml` key |
|---|---|---|---|
| `enabled` | `on` | Respawn on solid ground, not above a wiped chunk | `safe-respawn.enabled` |
| `search-radius` | `256` | How far to look for land, in blocks. The nearest land wins | `safe-respawn.search-radius` |

No land at all within `search-radius`? Then, as a last resort, you get a block to stand on: `safe-respawn.platform-block` in `config.yml` (default `glass`).

## Test locally

```bash
scripts/dev-server.sh paper random-letter-blocks
```

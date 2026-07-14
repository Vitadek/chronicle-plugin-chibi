# Chibi Assistant

A pixel-art companion for [Chronicle](https://github.com/Vitadek/chronicle). It sits in the
corner of the workspace, reacts to what you're writing, and — if you click it — reads the last
stretch of your prose and says something encouraging about it.

It is also the **reference plugin**: the smallest complete example of every moving part of the
Chronicle plugin system, and the one to copy when you're writing your own.

```
Settings → Plugins → Install from git
https://git.example.com/protoman/chronicle-plugin-chibi
```

## What it does

| | |
|---|---|
| **Idles** | Breathing sprite loop, bottom-right, out of the way of the editor. |
| **Notices you writing** | Cursor movement flips it to a scribbling animation with a floating book. |
| **Reads the mood** | Local, zero-token heuristics over the last 1000 characters: a burst of dialogue makes it chatter, combat words make it startle, and after 11pm it gets sleepy. |
| **Reacts to the AI** | Listens for `chronicle:ai-start` / `chronicle:ai-end` and thinks along with the app. |
| **Gives feedback** | Click it while idle and it sends the last ~10k characters to the host's AI service for one supportive sentence that has to name something specific, so you can tell it actually read the passage. |
| **Levels up** | Clicking a busy companion pokes it instead; the counter persists in plugin state. |
| **`#!/chibi_rename`** | Names it. Default is `ChronicleBot`. |

The AI feedback needs a provider key on the server (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY` or
`GEMINI_API_KEY`) — declared as `wants: ["host:ai"]`, not `requires`, so without one the plugin
still installs and everything except the feedback line works. It'll tell you so when you click it.

Only one plugin can occupy the `companion` slot, hence `conflicts: ["companion"]`.

## Writing your own plugin? Read these two things first

Chibi used to live *inside* the Chronicle repo, seeded into every deployment. Pulling it out into
its own repo broke it twice, in the two ways that catch every plugin author:

**1. Tailwind classes in a plugin are a lie.** Tailwind never scans plugin source. A utility class
only exists at runtime if the *host app* happens to use it somewhere else. Chibi's `w-32`,
`bottom-8` and `bg-amber-500` worked for as long as it sat under the app's source tree — Tailwind's
automatic source detection was picking them up. The moment it moved out, they stopped existing and
the companion rendered as an unpositioned pile in the top-left corner. **Nothing in this repo uses a
Tailwind class**: all styling is authored CSS in the `<style>` block in `src/index.tsx`, which always
works. `scripts/chibi.test.ts` fails the build if a `className` reappears that this plugin doesn't
define itself.

**2. A plugin cannot serve assets.** The server compiles `src/` into one JS module and hands the app
that; there is no static route for anything else. Chibi's sprite sheets used to be fetched from
`/plugins/chibi/Idle.png`, which only ever resolved because Chronicle shipped those PNGs in its
`public/` directory. Now they're base64 data URIs in `src/sprites.ts`, generated from `sprites/*.png`
by `./scripts/build-sprites.sh` — the plugin carries its own art, and installs anywhere.

Both traps are also written up in Chronicle's `PLUGINS.md`.

## Sprites

`sprites/*.png` are horizontal strips of 128×128 cells (64×64 for the book). The frame counts are
baked into the CSS keyframes in `src/index.tsx`:

| Sheet | Frames | Travel |
|---|---|---|
| `Idle.png` | 9 | −1152px |
| `Attack.png` | 8 | −1024px |
| `Dialogue.png` | 11 | −1408px |
| `Book.png` | 10 | −640px |

To swap the art: drop new sheets in `sprites/`, run `./scripts/build-sprites.sh`, and if the frame
count changed, update the matching `steps()` **and** the end `background-position` together. The
test checks that `steps(N) × cell == travel`; if they disagree, the sprite is sampled between cells
and the animation tears.

## Development

```bash
ln -s ../chronicle/node_modules node_modules   # types only; nothing here is built locally
npx tsx scripts/chibi.test.ts
```

There is no build step. Chronicle's server compiles the plugin with esbuild on install and on
update. To try a working copy without pushing: **Settings → Plugins → install from a local path**,
pointing at this directory.

## Licence

The code is MIT. The sprite sheets came with the original Chronicle bundle; check their provenance
before shipping them in anything commercial.

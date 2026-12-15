# Play 2048

An ad-free browser version of 2048 enhanced with **Rotate**, **Flip H**, and **Pivot** board moves plus a built-in **Expectimax AI** player.

**Play online:** https://play-2048.github.io/

## Features

- Ad-free, no sign-up, zero external dependencies (plain HTML, CSS, and JavaScript).
- **Rotate (`R`)** — rotates the board 90° clockwise with upright numbers.
- **Flip H** — mirrors the board horizontally.
- **Pivot** — reflects the board across the `/` anti-diagonal.
- **AI play** — Expectimax search with iterative deepening, lookup tables, and a transposition table. Keeps playing past 2048 until stopped or no moves remain.
- Best score saved locally in `localStorage`.

## Controls

- Arrow keys, `WASD`, or swipe on touchscreens to slide tiles.
- `R` to rotate clockwise (or use the Rotate / Flip H / Pivot buttons).

## Local checks

```bash
node test.js                        # pure 2048 logic unit & fuzz tests
node bench.js 20 30                 # headless AI benchmark (games, ms/move)
node scripts/check-seo.js           # validate metadata, sitemap, robots.txt, and assets
node scripts/update-sitemap.js      # refresh sitemap.xml lastmod from git history
node scripts/seo-optimize.js --dry-run  # preview monthly GSC/Bing metadata optimization
```

## Search engine indexing

See [SEO.md](SEO.md) for how the automated post-deploy workflow notifies search engines and the one-time verification steps for Google, Bing, DuckDuckGo, and Brave Search.
